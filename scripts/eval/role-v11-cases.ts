// Synthetic saved analyses only. Expected choices are never included in provider input.
const strong = "Strong Hire", mid = "Borderline", low = "Below Bar";
const activation = "Owned onboarding for a B2B SaaS product. Designed eight randomized tests and raised 30-day activation from 42 to 53 percent.";
const platform = "Prioritized shared permissions with engineering and design. Two internal teams adopted the service.";
const roadmap = "Owned a quarterly roadmap for three enterprise customers and cut account setup time from five days to two.";
const scope = "Coordinated two delivery teams for one quarter. No multi-year investment mandate is documented.";
const tenure = "Nine years in product management, including four years owning enterprise SaaS onboarding.";
type Requirement = ReturnType<typeof req>;
function req(requirement: string, proof: string, importance = "high", level = "direct") {
  return { requirement, importance, assessment: !proof ? "not_met" : level === "direct" ? "met" : "partial",
    evidence_level: proof ? level : "none", evidence: proof ? [proof] : [] };
}
function role(company: string, title: string, verdict: string, summary: string,
  requirements: Requirement[], gaps: [string,string,string][] = []) {
  const first = requirements[0];
  return {
    company, title,
    raw: {
      core_verdict: verdict, positioning_summary: summary,
      role_requirements: [...requirements, req("Experienced product leadership", tenure, "medium")],
      signals: [{signal_name:"Ownership and scope", rationale:summary,
        evidence:first.evidence, importance:"High", risk_level:verdict===strong?"low":verdict===low?"high":"medium"}],
      gaps:gaps.map(([gap_title,gap_description,recommended_fix],i) =>
        ({gap_title,gap_description,recommended_fix,priority:i+1})),
      plan:{next_best_action:gaps[0]?.[2] ?? "Lead with the outcome of your most relevant project."},
    },
  };
}
const enterprise = role("Brookline","Senior PM, Enterprise SaaS",strong,
  "Owned enterprise onboarding end to end with measurable setup and adoption outcomes.",
  [req("Own a B2B onboarding roadmap",roadmap,"gating"),req("Drive enterprise adoption",activation)]);
const growth = role("Orchard","Senior PM, Product Growth",strong,
  "Direct ownership of experiment design and activation outcomes at the required level.",
  [req("Design controlled onboarding experiments",activation,"gating"),req("Improve activation",activation)]);
const principal = role("Summit","Principal PM, Developer Platform",mid,
  "Relevant platform delivery, but the scale of strategic investment decisions remains unclear.",
  [req("Deliver shared services",platform),req("Set multi-year platform investment strategy",scope,"high","supporting")],
  [["Strategic scope","Two-team delivery does not establish multi-year allocation authority.","Identify a funding decision and its organizational reach."]]);
const payments = role("Harbor","Senior PM, Regulated Payments",mid,
  "Enterprise onboarding transfers, but mandatory chargeback ownership is unverified.",
  [req("Own chargeback operations in a regulated payment system","", "gating"),req("Reduce merchant setup time",roadmap)],
  [["Dispute ownership","The résumé does not establish responsibility for regulated dispute decisions.","Verify whether you owned chargeback operations before applying."]]);
const adoption = role("Cedar","Senior PM, Platform Adoption",mid,
  "Shared service adoption is demonstrated. Attribution of the rollout decision needs clarification.",
  [req("Drive adoption of an internal platform",platform,"gating"),req("Explain rollout decision rights",platform,"high","supporting")],
  [["Positioning","The launch is documented but your personal decision rights are implicit.","Describe the trade-off you owned during rollout."]]);
const ml = role("Quarry","Principal PM, ML Infrastructure",low,
  "Internal permissions work provides little evidence for ML infrastructure or organization-wide strategy.",
  [req("Own production model serving infrastructure","","gating"),req("Set cross-organization ML strategy","","high")],
  [["Model serving","No model deployment responsibility is documented.","Check for direct serving ownership."],
   ["Strategic mandate","No cross-organization ML decisions are established.","Build relevant strategic scope."]]);
const transformation = role("Aspen","Principal PM, Enterprise Transformation",low,
  "Relevant enterprise delivery, but this mandate requires enterprise-wide authority across business units.",
  [req("Own enterprise outcomes",roadmap),req("Direct multi-year transformation across divisions",scope,"gating","adjacent")],
  [["Executive mandate","Quarterly delivery falls short of a multi-year transformation mandate.","Establish cross-division investment experience first."]]);
const tie = (company:string,title:string) => role(company,title,mid,
  "Activation outcomes are clear, but durable adoption after the first quarter is unverified.",
  [req("Run activation tests",activation),req("Demonstrate six-month retention",activation,"high","supporting")],
  [["Retention window","Only first-month outcomes are documented.","Find six-month cohort outcomes."]]);
const cases = [
  { n:1, jobs:[principal,enterprise], types:["clear_preference"], winners:[2] },
  { n:2, jobs:[growth,role("Juniper","Senior PM, Enterprise Platform",strong,
    "Direct platform delivery meets the internal launch mandate. Impact is expressed through team adoption alone.",
    [req("Launch an internal platform",platform,"gating"),req("Prioritize with technical partners",platform)])],
    types:["slight_preference","clear_preference"], winners:[1] },
  { n:3, jobs:[payments,adoption], types:["clear_preference","slight_preference"], winners:[2] },
  { n:4, jobs:[transformation,ml], types:["no_strong_option"], winners:[1], allowEmpty:true },
  { n:5, jobs:[tie("Field","Senior PM, Customer Activation"),tie("Vale","Senior PM, Product Adoption")],
    types:["comparable","insufficient_evidence"], winners:[] },
  { n:6, jobs:[principal,ml,growth], types:["clear_preference"], winners:[3] },
  { n:7, jobs:[enterprise,principal,growth], types:["comparable"], winners:[1,3] },
  { n:8, jobs:[payments,role("Pine","Senior PM, Developer APIs",mid,
    "Internal platform delivery is transferable. External API ownership and versioning depth are unresolved.",
    [req("Own public developer APIs",platform,"high","adjacent"),req("Manage API migration and versioning","","high")],
    [["External customers","Internal consumers differ from paying developers.","Verify developer-facing work."],
     ["Versioning","No public migration plan is documented.","Find an API deprecation decision."]]),
    role("Willow","Senior PM, Enterprise SaaS",mid,
      "Enterprise delivery is supported. The barrier is how the résumé communicates who decided what.",
      [req("Own enterprise onboarding",roadmap,"gating"),req("Articulate decision ownership",roadmap,"high","supporting"),
       req("Explain stakeholder alignment",platform,"medium","supporting"),req("Explain measurement method",activation,"medium","supporting")],
      [["Attribution","Decision authority is implicit.","Name the decision you made."],
       ["Stakeholders","Partner roles are compressed.","Identify partners and responsibilities."],
       ["Measurement","The metric definition is abbreviated.","Clarify the measurement window."]])],
    types:["clear_preference","slight_preference"], winners:[3] },
];
const uuid = (i:number) => "a8110000-0000-4000-8000-"+String(i).padStart(12,"0");
export const scenarios = [1,3,5,8,2,4,6,7].map(n => {
  const row = cases[n-1];
  const jobs = row.jobs.map((job,i)=>({...job,jobId:uuid(n*100+i),analysisId:uuid(n*100+i+10)}));
  return { code:"RC-0"+n, goalId:uuid(n), jobs, types:row.types,
    preferred:row.winners.map(i=>jobs[i-1].jobId), allowEmpty:row.allowEmpty===true };
});
export type Scenario = typeof scenarios[number];

// Same RC-04 evidence and goal title on every pass. Separate database
// identities keep repeats independent without disabling caching or replay.
const weak = scenarios.find(s=>s.code==="RC-04")!;
function repeat(n:number):Scenario {
  const jobs=weak.jobs.map((j,i)=>({...j,jobId:uuid(1000*n+i),analysisId:uuid(1000*n+10+i)}));
  return {...weak,code:"RC-04-"+n,goalId:uuid(1000*n+20),jobs,preferred:[jobs[0].jobId]};
}
export const revalidation = [weak,repeat(2),repeat(3),...scenarios.slice(-2)];

// Independent identity for the second RC-07, preserving order and every evidence field.
const original = scenarios.find(s=>s.code==="RC-07")!;
const repeatedJobs = original.jobs.map((job,i)=>({...job,jobId:uuid(4000+i),analysisId:uuid(4010+i)}));
const repeated: Scenario = {...original,code:"RC-07-2",goalId:uuid(4020),jobs:repeatedJobs,
  preferred:repeatedJobs.filter((_,i)=>original.preferred.includes(original.jobs[i].jobId)).map(j=>j.jobId)};
export const validation11e = [...scenarios.filter(s=>["RC-02","RC-06","RC-07"].includes(s.code)),repeated];
