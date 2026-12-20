import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { evidenceFor, prompt, schemaFor, type Recommendation } from "../../lib/compare/recommendation";
import { responseModelSettings } from "../../lib/openai/models";
import type { Scenario } from "./role-v11-cases";

export const policy = {
  local: "http://127.0.0.1:55421", endpoint: "https://api.openai.com/v1/responses",
  model: "gpt-6-luna", effort: "none", output:1536, input:32768, framing:4096,
  calls:4, prior:6850, ceiling:50000, reservation:2110000, localLimit:2160000,
  originalLimit:10000000, // All money is integer micro-USD.
};
export const hash = (data:string | Buffer) => createHash("sha256").update(data).digest("hex");
export const profile = "23232323-aaaa-4bbb-8111-000000000001";
export const resumeId = "23232323-aaaa-4bbb-8111-000000000002";
export const goal = (s:Scenario) => ({
  title:"Product leadership · "+s.code.slice(0,5), target_level:null, target_function:"Product Management",
});
export function requestFor(s:Scenario) {
  const roles = s.jobs.map((job,i)=>({role:i+1,...evidenceFor(job.jobId,job.raw)}));
  return {
    ...responseModelSettings(),
    input:[{role:"system",content:prompt},{role:"user",content:JSON.stringify({goal:goal(s),roles})}],
    text:{format:{type:"json_schema",name:"role_recommendation",strict:true,schema:schemaFor(roles)}},
    max_output_tokens:policy.output,
    instructions:"Return the final structured JSON immediately. Keep field values concise. Do not emit commentary or extra whitespace.",
  };
}
export function checkRequest(s:Scenario, url:string, method:string, body:string) {
  assert.equal(url,policy.endpoint);
  assert.equal(method,"POST");
  const data=JSON.parse(body);
  assert.equal(data.model,policy.model);
  assert.equal(data.reasoning?.effort,policy.effort);
  const expected=requestFor(s);
  // PostgREST can reorder object keys. Compare the complete decoded input.
  assert.deepEqual(JSON.parse(data.input[1].content),JSON.parse(expected.input[1].content));
  data.input[1].content=expected.input[1].content;
  assert.deepEqual(data,expected);
  assert.ok(Buffer.byteLength(body)+policy.framing<=policy.input,"Input bound exceeded");
}
export function cost(input:number,output:number) {
  assert.ok(Number.isSafeInteger(input)&&input>0&&input<=policy.input);
  assert.ok(Number.isSafeInteger(output)&&output>0&&output<=policy.output);
  return Math.ceil(input/8+output/2);
}
export const hold=cost(policy.input,policy.output);
export function checkQuota(used:number,remaining:number) {
  assert.ok(Number.isSafeInteger(remaining) && remaining>=0 && remaining<=policy.calls);
  assert.ok(Number.isSafeInteger(used) && used>=0 && used+remaining<=15,
    "Insufficient daily comparison units. Wait for the UTC reset.");
}
export function authorize(count:number, spent:number, pending:number) {
  assert.ok(Number.isSafeInteger(count)&&count>=0&&count<policy.calls);
  assert.equal(pending,0,"Outstanding reservation");
  assert.ok(Number.isSafeInteger(spent)&&spent>=policy.prior&&spent+hold<=policy.ceiling,"Budget exceeded");
  assert.ok(spent+policy.reservation<=policy.localLimit);
}
export function matchExpected(s:Scenario,answer:Recommendation) {
  assert.ok(s.types.includes(answer.type),"Unexpected recommendation type");
  if (!(s.allowEmpty && !answer.preferred.length))
    assert.deepEqual([...answer.preferred].sort(),[...s.preferred].sort(),"Unexpected priority");
}
export function mock(s:Scenario):Recommendation {
  const refs=(ref:string)=>s.jobs.map(j=>({jobId:j.jobId,ref}));
  const labels = s.jobs.map((_,i)=>"Role "+(i+1));
  const targets = labels.filter((_,i)=>s.preferred.includes(s.jobs[i].jobId));
  return {type:s.types[0] as Recommendation["type"],preferred:s.preferred,
    summary:"Compare the evidence for "+labels.join(" and ")+".",
    roles:refs("R1").map(x=>({...x,assessment:"Review the first requirement."})),
    factors:[{explanation:"Compare the core requirements.",sources:refs("R1")},
      {explanation:"Consider the scope of ownership.",sources:refs("S1")}],
    change:"Verify the scope of decisions.",next:targets.length?"Prepare examples for "+targets.join(" and ")+".":"Review project notes."};
}
