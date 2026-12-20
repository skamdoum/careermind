import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { revalidation, scenarios, validation11e } from "../eval/role-v11-cases";
import { authorize, checkQuota, checkRequest, cost, hold, matchExpected, mock, policy, requestFor } from "../eval/role-v11-policy";
import { validStructuredText } from "../../lib/openai/investigation-output";
import { evidenceFor, prompt, schemaFor, validate } from "../../lib/compare/recommendation";

test("two four-call batches, frozen case order, unique role and analysis IDs",()=>{
  assert.deepEqual(scenarios.map(s=>s.code),[1,3,5,8,2,4,6,7].map(n=>"RC-0"+n));
  const jobs=scenarios.flatMap(s=>s.jobs);
  assert.equal(jobs.length,19);
  assert.equal(new Set(jobs.flatMap(j=>[j.jobId,j.analysisId])).size,38);
  assert.equal(new Set(scenarios.map(s=>s.goalId)).size,8);
  assert.equal(scenarios[3].jobs.map(j=>j.raw.gaps.length).join(","),"1,2,3");
});
for (const s of scenarios) test(s.code+" strict input, evidence and acceptance rules",()=>{
  const request=requestFor(s);
  checkRequest(s,policy.endpoint,"POST",JSON.stringify(request));
  assert.ok(!/winners|preferred|analysisId|resumeId|file_id/.test(request.input[1].content));
  const evidence=s.jobs.map(j=>evidenceFor(j.jobId,j.raw));
  const answer=mock(s);
  matchExpected(s,validate(answer,evidence));
  assert.throws(()=>matchExpected(s,{...answer,preferred:["other"]}));
  assert.throws(()=>validate({...answer,factors:[]},evidence));
  assert.throws(()=>validate({...answer,roles:answer.roles.map(r=>({...r,ref:"G999"}))},evidence));
});
test("RC-02 keeps exact evidence, uses qualitative outcome prose and still requires an advantage",()=>{
  const s=validation11e[0];
  const evidence=s.jobs.map(j=>evidenceFor(j.jobId,j.raw));
  const request=requestFor(s);
  assert.match(request.input[1].content,/from 42 to 53 percent/);
  assert.equal(request.input[0].content,prompt);
  assert.match(prompt,/delivery, adoption and downstream impact/);
  assert.match(prompt,/only that job's requirements/);
  assert.match(prompt,/describe the strength alone/);
  assert.match(prompt,/performance metrics qualitatively/);
  const result=mock(s);
  result.summary="Role 1 has stronger evidence of improved activation, while Role 2 shows team adoption alone.";
  result.roles[0].assessment="You demonstrated controlled experimentation and increased activation.";
  result.roles[1].assessment="Two teams adopted your platform, but its broader impact remains unclear.";
  result.factors[0].explanation="Role 1 has evidence of activation gains while Role 2 shows adoption by internal teams.";
  result.next="For Role 1, explain how you designed the onboarding experiments.";
  matchExpected(s,validate(result,evidence));
  const tie={...result,type:"comparable" as const,preferred:[],summary:"Role 1 and Role 2 both show direct ownership."};
  assert.throws(()=>matchExpected(s,validate(tie,evidence)),/Unexpected recommendation type/);
  for(const assessment of [
    "Your eight randomized tests raised activation from 42 to 53 percent.",
    "Activation rose from 42% to 53%.",
    "You have a 90% chance of being hired.",
  ]){
    const bad=structuredClone(result);
    bad.roles[0].assessment=assessment;
    assert.throws(()=>validate(bad,evidence),/Invalid comparison/);
    assert.equal(bad.roles[0].assessment,assessment);
  }
});
test("V1.1E repeats identical RC-07 evidence with independent cache identities",()=>{
  assert.deepEqual(validation11e.map(s=>s.code),["RC-02","RC-06","RC-07","RC-07-2"]);
  assert.equal(validation11e.length,policy.calls);
  const [,,original,repeat]=validation11e;
  assert.notEqual(original.goalId,repeat.goalId);
  assert.deepEqual(original.jobs.map(j=>j.raw),repeat.jobs.map(j=>j.raw));
  assert.deepEqual(repeat.preferred,[repeat.jobs[0].jobId,repeat.jobs[2].jobId]);
  assert.equal(new Set(validation11e.flatMap(s=>s.jobs.map(j=>j.jobId))).size,11);
  assert.equal(new Set(validation11e.flatMap(s=>s.jobs.map(j=>j.analysisId))).size,11);
  assert.equal(policy.model,"gpt-6-luna");
  assert.equal(policy.effort,"none");
  assert.equal(policy.output,1536);
});
test("four calls retain all seventeen charges and stop before quota or budget exhaustion",()=>{
  assert.equal(hold,4864);
  assert.equal(policy.ceiling,50000);
  assert.equal(cost(1,1),1);
  assert.equal(policy.prior,2222+1999+1339+916+374);
  for(let i=0;i<4;i++)authorize(i,policy.prior+i*hold,0);
  assert.equal(policy.prior+4*hold,26306);
  for(const count of [-1,4,5,1.5,NaN])assert.throws(()=>authorize(count,policy.prior,0));
  authorize(3,50000-hold,0);
  assert.throws(()=>authorize(3,50001-hold,0));
  for(const n of [-1,0,2222,4221,5560,6476,6849,NaN,Infinity,0.5])assert.throws(()=>authorize(0,n,0));
  for(const pending of [1,hold,2110000])assert.throws(()=>authorize(0,policy.prior,pending));
  for(const used of [12,13,14,15,16])assert.throws(()=>checkQuota(used,4));
  for(const remaining of [-1,0.5,5])assert.throws(()=>checkQuota(0,remaining));
  checkQuota(11,4);
  checkQuota(14,1);
  checkQuota(15,0);
  checkQuota(0,4);
});
test("RC-04 repeats preserve evidence but force independent cache identities",()=>{
  assert.deepEqual(revalidation.map(s=>s.code),["RC-04","RC-04-2","RC-04-3","RC-06","RC-07"]);
  assert.equal(new Set(revalidation.map(s=>s.goalId)).size,5);
  assert.equal(new Set(revalidation.flatMap(s=>s.jobs.map(j=>j.analysisId))).size,12);
  for(const s of revalidation.slice(0,3)){
    assert.deepEqual(s.jobs.map(j=>j.raw),revalidation[0].jobs.map(j=>j.raw));
    const schema=requestFor(s).text.format.schema;
    const good=mock(s);
    assert.ok(validStructuredText(JSON.stringify(good),schema));
    assert.ok(validStructuredText(JSON.stringify({...good,preferred:[]}),schema));
    const bad={...good,type:"slight_preference"};
    assert.ok(!validStructuredText(JSON.stringify(bad),schema));
    assert.throws(()=>validate(bad,s.jobs.map(j=>evidenceFor(j.jobId,j.raw))));
  }
});
test("conditional category sets match the verdict hierarchy across every two and three role combination",()=>{
  const labels=["Strong Hire","Borderline","Below Bar"];
  for(const size of [2,3])for(let i=0;i<3**size;i++){
    const ranks=Array.from({length:size},(_,j)=>Math.floor(i/3**j)%3);
    const jobs=ranks.map((rank,j)=>evidenceFor(String(j),{...scenarios[0].jobs[0].raw,core_verdict:labels[rank]}));
    const schema=schemaFor(jobs);
    const types=(schema.properties?.type as {enum:string[]}).enum;
    const best=Math.min(...ranks), leaders=ranks.filter(x=>x===best).length;
    assert.equal(types.includes("no_strong_option"),best===2);
    assert.equal(types.includes("comparable"),best!==2 && leaders>=2);
    assert.equal(types.includes("insufficient_evidence"),best!==2 && leaders===size);
    for(const t of ["clear_preference","slight_preference"])assert.equal(types.includes(t),best!==2);
    assert.deepEqual(schemaFor([...jobs].reverse()),schema);
  }
});
test("ambiguous or excessive usage cannot release a hold",()=>{
  for(const n of [-1,0,0.1,NaN,Infinity,32769])assert.throws(()=>cost(n,1));
  for(const n of [-1,0,0.1,NaN,Infinity,1537])assert.throws(()=>cost(1,n));
});
test("fail closed on model, allowance, reasoning, payload, schema, tool or destination changes",()=>{
  const s=scenarios[0], req=requestFor(s);
  const inspect=(body:unknown,url=policy.endpoint,method="POST")=>checkRequest(s,url,method,JSON.stringify(body));
  for(const patch of [{model:"other"},{reasoning:{effort:"high"}},{max_output_tokens:1537},
    {tools:[{}]},{text:{}},{instructions:"changed"},{input:requestFor(scenarios[1]).input}])
    assert.throws(()=>inspect({...req,...patch}));
  assert.throws(()=>inspect(req,policy.endpoint+"/other"));
  assert.throws(()=>inspect(req,policy.endpoint,"GET"));
  assert.throws(()=>checkRequest(s,policy.endpoint,"POST"," ".repeat(32768)+JSON.stringify(req)));
});
test("invalid approvals and extra CLI flags stop before opening a local session",()=>{
  for (const args of [["--live-11e"],["--live-11e","0".repeat(64)],["--verify-11e","extra"],["--live-11d"],["--live-11d","0".repeat(64)],["--verify-11d","extra"],["--live-11c"],["--live-11c","0".repeat(64)],["--verify-11c","extra"],["--live-11b"],["--live-11b","0".repeat(64)],["--verify-11b","extra"],["--live-11a"],["--live-11a","0".repeat(64)],["--live-a"],["--live-b","0".repeat(64)],["--verify","extra"],["--live"]]){
    const res=spawnSync(process.execPath,["--import","tsx","scripts/eval/role-v11.mts",...args],
      {encoding:"utf8",env:{PATH:process.env.PATH,NODE_ENV:"test"},timeout:10000});
    assert.equal(res.status,1);
    assert.match(res.stderr,/Invalid mode or approval digest/);
    assert.match(res.stderr,/dispatched: 0, spent: 6850, pending: 0/);
  }
});
