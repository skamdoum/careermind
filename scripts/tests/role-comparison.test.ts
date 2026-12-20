import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RecommendationPanel } from "../../app/dashboard/goals/[id]/Recommendation";
import { describeRoles } from "../../lib/compare/role-references";
import { evidenceFor, validate, selection, comparisonKey, prompt, type Recommendation } from "../../lib/compare/recommendation";
import { runComparison, type Analysis } from "../../lib/compare/run";

const ids = [randomUUID(),randomUUID(),randomUUID()];
const [a,b,c] = ids;
function result(verdict = "Borderline", gap = "Document existing platform ownership") {
  return {
    core_verdict: verdict, positioning_summary: "Delivered a platform launch",
    role_requirements: [{requirement:"Platform ownership",importance:"high",
      assessment:"partial",evidence_level:"supporting",evidence:["Launched for two teams"]}],
    signals: [], gaps: [{gap_title:gap, gap_description:gap, recommended_fix:gap}],
    plan: {next_best_action:gap},
  };
}
function answer(jobs:string[], type:Recommendation["type"], preferred:string[]): Recommendation {
  const refs = (ref:string) => jobs.map(jobId => ({jobId,ref}));
  return { type, preferred, summary:"Consider the ownership evidence.",
    factors:[
      {explanation:"Compare scope of platform ownership.",sources:refs("R1")},
      {explanation:"Check the work needed to close each gap.",sources:refs("G1")},
    ],
    roles:refs("G1").map(r => ({...r,assessment:"Clarify the scope of ownership."})),
    change:"Evidence of direct ownership could change the comparison.",next:"Confirm scope before applying.",
  };
}
const strong="Strong Hire", mid="Borderline", low="Below Bar";
test("V1.1B unfinished factors fail closed, including fragments just below the former limit",()=>{
  const jobs = ids.map(id=>evidenceFor(id,result()));
  const data = answer(ids,"comparable",[a,c]);
  for(const ending of ["your evidence shows one quarter","so your platform work—",
    "Both show direct, G","customer-facing roadmap ownership, while","while.","and..."]){
    const fragment = ("Your example demonstrates delivery. ".repeat(10)).slice(0,258-ending.length)+" "+ending;
    data.factors[0].explanation = fragment;
    assert.throws(()=>validate(data,jobs),/Unfinished/);
    assert.equal(data.factors[0].explanation,fragment);
  }
  const complete = "Role 1 requires shared-service delivery, which you demonstrated with permissions adopted by two internal teams. " +
    "Role 2 requires production model-serving ownership and cross-organization ML strategy, neither of which is documented in the examples you provided.";
  data.factors[0].explanation = complete+" That difference matters.";
  assert.ok(data.factors[0].explanation.length>260);
  assert.deepEqual(validate(data,jobs),data);
  assert.throws(()=>validate({...data,next:"Prepare examples for Roles 1 and 4."},jobs),/Unknown comparison role/);
  assert.throws(()=>validate({...data,summary:"Your experience suggests"},jobs),/Unfinished/);
  data.factors[0].explanation = "x".repeat(420)+".";
  assert.throws(()=>validate(data,jobs));
});
test("numbered references use trusted names in canonical order across the rendered recommendation",()=>{
  const names=["Brookline","Summit","Orchard"];
  assert.equal(describeRoles("Roles 1, 2, and 3.",names),"Brookline, Summit, and Orchard.");
  assert.equal(describeRoles("Role #3 or Role 1.",names),"Orchard or Brookline.");
  assert.equal(describeRoles("roles 1 & 3",names),"Brookline & Orchard");
  assert.throws(()=>describeRoles("Roles 1 and 0.",names));
  const data=answer(ids,"comparable",[a,c]);
  data.next="Prepare concise examples for Roles 1 and 3.";
  data.factors[0].explanation="Role 2 requires experience with shared services.";
  const roles=ids.slice().sort().map((id,i)=>({id,name:names[i],result:result()})).reverse();
  const html=renderToStaticMarkup(createElement(RecommendationPanel,{roles,data}));
  assert.match(html,/Prepare concise examples for Brookline and Orchard\./);
  assert.match(html,/Summit requires experience with shared services/);
  assert.doesNotMatch(html,/\broles? #?\d/i);
});
test("distinguish requirements from candidate evidence and name both preferred roles only for a pair",()=>{
  assert.match(prompt,/what each role requires and what you have demonstrated/);
  const roles = ids.slice().sort().map((id,i)=>({id,name:["Brookline","Summit","Orchard"][i],result:result()}));
  const render = (preferred:string[])=>renderToStaticMarkup(createElement(RecommendationPanel,{
    data:answer(ids,"comparable",preferred), roles,
  }));
  assert.match(render([roles[0].id,roles[2].id]),/Prioritize both Brookline and Orchard/);
  assert.match(render([]),/These roles are similarly competitive/);
});
const scenarios: [string,string[],Recommendation["type"],string[]][] = [
  ["strong over borderline",[strong,mid],"clear_preference",[a]],
  ["strong over below bar",[low,strong],"clear_preference",[b]],
  ["borderline over below bar",[mid,low],"slight_preference",[a]],
  ["equal strong with a supported edge",[strong,strong],"slight_preference",[b]],
  ["below bar with relative attainability",[low,low],"no_strong_option",[a]],
  ["no viable choice",[low,low,low],"no_strong_option",[]],
  ["genuine tie",[mid,mid],"comparable",[]],
  ["insufficient evidence",[mid,mid],"insufficient_evidence",[]],
  ["one leader",[low,strong,mid],"clear_preference",[b]],
  ["two leaders",[strong,mid,strong],"comparable",[a,c]],
  ["three comparable",[mid,mid,mid],"comparable",[]],
];
for (const [name,verdicts,type,preferred] of scenarios) test(name, () => {
  const jobs = verdicts.map((v,i) => evidenceFor(ids[i],result(v)));
  const mock = answer(ids.slice(0,jobs.length),type,preferred);
  if (name==="equal strong with a supported edge")
    mock.summary="Role 2 has stronger measured impact than Role 1.";
  assert.deepEqual(validate(mock,jobs),mock);
});
test("equal borderline, presentation versus a genuine mandatory experience gap", () => {
  const barrier = result(mid,"No payments ownership experience, confirmed by candidate");
  Object.assign(barrier.role_requirements[0],{importance:"gating",assessment:"not_met",
    requirement:"Payments ownership",evidence_level:"none",evidence:[]});
  const jobs = [evidenceFor(a,result()),evidenceFor(b,barrier)];
  const mock = answer([a,b],"clear_preference",[a]);
  mock.summary="Role 1 needs clearer attribution, while Role 2 requires experience you lack.";
  mock.factors[1].explanation = "Role 1 needs better documentation. Role 2 requires new experience.";
  assert.equal(validate(mock,jobs).preferred[0],a);
  assert.equal(jobs[1].records[0].ref,"R1");
});
test("a sole winner among equals needs a direct comparison and joint evidence",()=>{
  const jobs=[strong,mid,strong].map((v,i)=>evidenceFor(ids[i],result(v)));
  const winner=answer(ids,"clear_preference",[a]);
  winner.summary="Role 1 is the strongest current fit because you demonstrate ownership.";
  assert.throws(()=>validate(winner,jobs),/Missing direct/);
  winner.summary="Role 1 has stronger outcome evidence than Role 3.";
  assert.deepEqual(validate(winner,jobs),winner);
  winner.factors[0].sources.pop();
  winner.factors[1].sources.shift();
  assert.throws(()=>validate(winner,jobs),/Missing direct/);
});
test("the change field may address a lower-ranked option but the action serves the leaders",()=>{
  const jobs=[strong,mid,strong].map((v,i)=>evidenceFor(ids[i],result(v)));
  const tie=answer(ids,"comparable",[a,c]);
  tie.change="Documenting funding authority could improve Role 2.";
  tie.next="Prepare examples for Roles 1 and 3.";
  assert.deepEqual(validate(tie,jobs),tie);
  for(const next of ["For Role 2, identify a funding decision you influenced.","Prepare only for Role 1."])
    assert.throws(()=>validate({...tie,next},jobs),/Next action/);
  const single=answer(ids,"clear_preference",[c]);
  single.next="Prepare examples for Role 2.";
  assert.throws(()=>validate(single,[mid,low,strong].map((v,i)=>evidenceFor(ids[i],result(v)))),/Next action/);
});
test("reject internal codes throughout prose and keep structured references and technical terms",()=>{
  const jobs=[evidenceFor(a,result(strong)),evidenceFor(b,result(mid))];
  const data=answer([a,b],"clear_preference",[a]);
  data.next="For Role 1, document your Amazon S3 migration.";
  assert.deepEqual(validate(data,jobs),data);
  for(const text of ["Demonstrated (R1, R2).","Supported by [S3].","Improve G1.","See ref S1."]){
    for(const key of ["summary","next","change"])assert.throws(()=>validate({...data,[key]:text},jobs),/Internal citation/);
    assert.throws(()=>validate({...data,roles:data.roles.map(r=>({...r,assessment:text}))},jobs),/Internal citation/);
    assert.throws(()=>validate({...data,factors:data.factors.map(f=>({...f,explanation:text}))},jobs),/Internal citation/);
  }
});
test("rejects invented records, malformed results, mismatched verdicts and artificial rankings", () => {
  const jobs = [evidenceFor(a,result(strong)),evidenceFor(b,result(low))];
  const good = answer([a,b],"clear_preference",[a]);
  for (const bad of [
    {}, {...good, preferred:[b]}, {...good, preferred:[]}, {...good, preferred:[a,a]},
    {...good, type:"no_strong_option"}, {...good, summary:"92% fit"},
    {...good, next:"Apply for Role 3"}, {...good, verdict:strong},
    {...good, roles:[good.roles[0],good.roles[0]]}, {...good, roles:good.roles.slice(1)},
    answer([a,c],"clear_preference",[a]), answer([a,b],"comparable",[]),
    {...good, factors:good.factors.map(f=>({...f,sources:[{jobId:a,ref:"R9"},{jobId:b,ref:"R1"}]}))},
    {...good, roles:good.roles.map(r=>({...r,ref:"S1"}))},
  ]) assert.throws(()=>validate(bad,jobs));
  assert.throws(()=>validate(good,ids.slice(0,2).map(id=>evidenceFor(id,result(low)))));
});
test("selection accepts identifiers only and cache varies with scope, content, IDs and combinations", () => {
  const roles = ids.map(jobId => ({jobId,analysisId:randomUUID()}));
  const input = {goalId:randomUUID(),resumeId:randomUUID(),roles};
  assert.ok(selection.safeParse(input).success);
  for (const invalid of [[roles[0]], [roles[0],roles[0]], [...roles,roles[0]], [{...roles[0],verdict:strong},roles[1]]])
    assert.ok(!selection.safeParse({...input,roles:invalid}).success);
  const list = roles.map(r=>({...r,...evidenceFor(r.jobId,result())}));
  const pair = list.slice(0,2), scope = {goal:"Growth"};
  const key = comparisonKey(scope,pair);
  assert.equal(comparisonKey(scope,[...pair].reverse()),key);
  assert.notEqual(comparisonKey({goal:"Platform"},pair),key);
  assert.notEqual(comparisonKey(scope,list),key);
  assert.notEqual(comparisonKey(scope,[list[0],{...list[1],summary:"Changed"}]),key);
  assert.notEqual(comparisonKey(scope,[list[0],{...list[1],analysisId:randomUUID()}]),key);
});
test("saved evidence must pass the original grounding rules", () => {
  const bad = result();
  bad.role_requirements[0].assessment = "met";
  bad.role_requirements[0].evidence_level = "none";
  assert.throws(() => evidenceFor(a,bad));
});
test("renders trusted labels, cited evidence and a qualified weak-option headline", () => {
  const data = answer([a,b],"no_strong_option",[a]);
  data.summary = "Role 1 needs more evidence.";
  const html = renderToStaticMarkup(createElement(RecommendationPanel, { data,
    roles: [a,b].sort().map((id,i) => ({id, name:i ? "B" : "Platform <PM>",result:result(low)})),
  }));
  assert.match(html,/No strong option yet/);
  assert.match(html,/Platform &lt;PM&gt; needs more evidence/);
  assert.match(html,/Launched for two teams/);
  assert.ok(!html.includes(a) && !html.includes(b));
});
test("only missing roles run, published results survive comparison failure and retry",async()=>{
  const data = () => ({analysisId:randomUUID(),result:result()});
  const saved:Record<string,Analysis> = {[a]:data(),[b]:data()};
  const calls:string[] = [];
  const analyze = async (id:string) => { calls.push(id); return data(); };
  const publish = (id:string,row:Analysis) => {saved[id]=row;};
  await assert.rejects(runComparison(ids,saved,analyze,publish,async()=>{throw Error("Unavailable");}));
  await runComparison(ids,saved,analyze,publish,async pairs=>{assert.equal(pairs.length,3);});
  assert.deepEqual(calls,[c]);
});
test("partial failures stop before recommendation",async()=>{
  const published:string[] = [];
  await assert.rejects(runComparison(ids,{},async id=>{
    if(id===b) throw Error("Paused");
    return {analysisId:randomUUID(),result:result()};
  },id=>published.push(id),async()=>assert.fail()),/Paused/);
  assert.deepEqual(published,[a]);
});

// Drive the actual client handlers with a small hook double and synthetic fetch.
/* eslint-disable @typescript-eslint/no-explicit-any -- JSX and module loader test boundary */
test("checkboxes only read history, explicit double click posts once and selection clears the panel",async()=>{
  const require = createRequire(import.meta.url);
  const hooks:any[] = [], effects: (()=>void)[] = [];
  let cursor=0;
  const load = (Module as any)._load, originalFetch=global.fetch;
  const calls:string[]=[];
  const storage = Object.getOwnPropertyDescriptor(globalThis,"sessionStorage");
  const memory = new Map<string,string>();
  Object.defineProperty(globalThis,"sessionStorage",{configurable:true,value:{
    getItem:memory.get.bind(memory),setItem:memory.set.bind(memory),removeItem:memory.delete.bind(memory),
  }});
  const react = require("react");
  try {
    (Module as any)._load = function(name:string,...args:unknown[]){
      if(name==="react") return {...react,
        useState:(initial:any)=>{
          const i=cursor++;
          if(!(i in hooks)) hooks[i]=initial;
          return [hooks[i],(v:any)=>{hooks[i]=typeof v==="function"?v(hooks[i]):v;}];
        },
        useRef:(v:any)=>hooks[cursor++]??={current:v},
        useEffect:(fn:()=>void,deps:unknown[])=>{
          const i=cursor++;
          if(!hooks[i] || deps.some((d,j)=>d!==hooks[i][j])) effects.push(fn);
          hooks[i]=deps;
        }};
      return load.call(this,name,...args);
    };
    const Component=require("../../app/dashboard/goals/[id]/RoleComparison.tsx").default;
    const jobs=ids.map(id=>({id,role_title:id}));
    global.fetch=async (url,opts)=>{
      calls.push((opts?.method??"GET")+" "+url);
      const data=String(url).includes("latest")?{id:"resume"}:opts?.method==="POST"
        ?answer([a,b],"comparable",[]):[{career_goal_id:"goal",resume_id:"resume",status:"completed",
          id:randomUUID(),raw_json:result(),created_at:"2026-12-19"}];
      return Response.json({success:true,data});
    };
    const render=async()=>{
      cursor=0;
      const nodes:any[]=[];
      function walk(v:any){
        if(Array.isArray(v)) return v.forEach(walk);
        if(v?.props){nodes.push(v);walk(v.props.children);}
      }
      walk(Component({goalId:"goal",jobs}));
      effects.splice(0).forEach(fn=>fn());
      await new Promise(resolve=>setImmediate(resolve));
      return nodes;
    };
    await render();
    for(const index of [0,1]){
      const nodes=await render();
      nodes.filter(x=>x.type==="input")[index].props.onChange({target:{checked:true}});
      await render();
    }
    const button=(await render()).find(n=>n.type==="button");
    assert.ok(button);
    assert.ok(calls.every(s=>s.startsWith("GET")));
    await Promise.all([button.props.onClick(),button.props.onClick()]);
    assert.deepEqual(calls.filter(s=>s.startsWith("POST")),["POST /api/goals/goal/compare"]);
    const nodes=await render();
    assert.ok(nodes.some(n=>n.props.data?.type==="comparable"));
    nodes.find(n=>n.props.onNavigate).props.onNavigate();
    assert.equal(memory.size,1);
    const [key,snapshot]=[...memory][0];
    assert.ok(!snapshot.includes("ownership"));
    hooks.length=0;
    const requests:any[]=[];
    const fakeFetch=global.fetch;
    global.fetch=async(url,opts)=>{
      if(opts?.method==="POST") requests.push(JSON.parse(String(opts.body)));
      return fakeFetch(url,opts);
    };
    await render(); await render();
    const returned=await render();
    assert.equal(memory.size,0);
    assert.equal(requests.length,1);
    assert.equal(requests[0].cacheOnly,true);
    assert.deepEqual(requests[0].roles.map((r:any)=>r.jobId),[a,b]);
    assert.ok(returned.some(n=>n.props.data?.type==="comparable"));
    returned.find(n=>n.type==="input").props.onChange({target:{checked:false}});
    assert.ok(!(await render()).some(n=>n.props.data));
    for(const invalid of ["broken",JSON.stringify({...JSON.parse(snapshot),scope:"other"}),
        JSON.stringify({...JSON.parse(snapshot),ids:[a,a]})]){
      hooks.length=0;
      memory.set(key,invalid);
      await render();
      assert.ok(!(await render()).some(n=>n.type==="input" && n.props.checked));
    }
    assert.equal(requests.length,1);
  } finally {
    if(storage) Object.defineProperty(globalThis,"sessionStorage",storage);
    else Reflect.deleteProperty(globalThis,"sessionStorage");
    (Module as any)._load=load;
    global.fetch=originalFetch;
  }
});
