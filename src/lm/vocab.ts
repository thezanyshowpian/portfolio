// Curated continuation vocabulary for /api/predict (p4-12a). Plain constants, no imports: portable to workerd.
// CONT = common lowercase English words that read naturally after a tech / ML / quant / engineering tagline.
// Every entry matches /^[a-z0-9]{1,9}$/ (checked in predict.check.ts) and is not banned by the shared guard.
const w = (s: string): string[] => s.split(/\s+/).filter(Boolean);

const VERB_BASE = w(`build design train learn solve predict code ship trade analyse analyze optimize generate detect explore
  create write test debug deploy automate model simulate measure study teach read make tinker research develop craft
  tune fit compute scale improve invent prototype visualize forecast estimate hack run use try love like need want see
  think believe turn grow work play fix find chase map plan lead share explain discover reason compile parse render
  sketch draw count rank sort search track monitor evaluate validate secure launch maintain refactor ask answer`);
const VERB_S = w(`builds designs trains learns solves predicts codes ships trades analyses analyzes optimizes generates detects
  explores creates writes tests debugs deploys automates models simulates measures studies teaches reads makes tinkers
  researches develops crafts tunes fits computes scales improves invents prototypes forecasts estimates hacks runs uses
  tries loves likes needs wants sees thinks turns grows works plays fixes finds chases maps plans leads shares explains
  discovers reasons compiles parses renders sketches draws counts ranks sorts searches tracks monitors evaluates
  validates launches maintains refactors asks answers`);
const VERB_ING = w(`building designing training learning solving predicting coding shipping trading optimizing
  generating exploring creating writing testing debugging deploying modeling studying teaching reading making
  researching developing improving working playing finding sharing explaining discovering`);
const VERB_ED = w(`built designed trained learned solved predicted coded shipped traded optimized generated explored
  created written tested debugged deployed studied taught made developed improved turned found shared`);
const NOUN_SG = w(`model system tool coder engineer builder developer quant student learner maker thinker hacker tinkerer
  analyst researcher scientist designer programmer trader mechanic inventor creator problem signal market insight focus goal value
  pattern program compiler engine machine robot network algorithm function project product prototype pipeline
  framework library language software code data research math maths physics science logic design machine mind idea
  story result skill craft game app website engine agent chatbot dataset feature metric loss gradient vector matrix
  tensor kernel sensor circuit gear motor turbine structure force energy motion fluid heat signal noise world future
  past habit hobby passion curiosity career journey path way team club lab course degree theory practice puzzle
  challenge solution answer question`);
const NOUN_PL = w(`things models systems tools coders engineers builders developers quants students learners makers thinkers
  hackers analysts researchers scientists designers programmers traders inventors creators problems signals markets
  insights patterns programs compilers engines machines robots networks algorithms functions projects products
  prototypes pipelines frameworks libraries languages ideas stories results skills games apps agents chatbots
  datasets features metrics gradients vectors matrices tensors kernels sensors circuits gears motors turbines
  structures forces ideas worlds futures habits hobbies teams clubs labs courses puzzles challenges solutions answers
  questions papers notes tests bugs demos plans strategies experiments equations proofs charts graphs forecasts`);
const ADJ = w(`robust fast new deep curious daily real simple clean small large smart open practical useful creative
  careful better best good great hard easy quick careful clear honest sharp strong precise rigorous scalable reliable
  efficient elegant modern classic mechanical digital applied numeric neural linear random smooth bold bright
  playful patient driven hungry eager fresh early late early first next last every each many more most few some
  other same different old young long short high low early live local global open free fun`);
const ADV = w(`daily well fast slowly quickly carefully often always never together everyday nightly weekly again
  better faster deeper smarter simply clearly openly mostly mainly really truly quietly`);
const MISC = w(`ai ml everything something nothing anything everyone someone people humans machines science tech technology
  engineering mathematics statistics computing coffee music chess football cricket books papers puzzles
  ideas fun curiosity learning growth progress details basics scratch production practice theory reality`);

// plain words that short endings lean on
const ENDING = w(`complex complexity level happens knowledge master night choice nature escape relax understand architect
  deepens beautiful beauty heart mind smarter profit value power impact matters matter counts sense joy magic art
  chaos order truth clarity future tomorrow today morning evening weekend time life hands scratch core edge edges
  behind because until beyond under change changes moves move keep keeps still useful worth big next idea explain
  answers people person friends users own thing kind dream dreams goal speed depth detail trust luck coffee tea
  music sleep break breaks broken broke enjoy enjoys enjoying solving asking thinking tinkering training
  handle handles power powers drive drives driving think thinks connect connects adapt adapts perform performs
  curious hungry excited happy proud ready obsessed algorithm tasks task work works done right`);

const LINK = w(`and with for who that in from by to at`);
const PL_PICK = w(`models systems tools data code markets signals problems software compilers engines insights ideas products
  projects agents networks algorithms pipelines results skills tests`);
const ROLE_PICK = w(`coder engineer builder student quant developer learner maker thinker hacker analyst designer
  programmer tinkerer researcher scientist trader`);
const VB_PICK = w(`build design train learn solve predict code ship trade analyse analyze optimize generate detect explore
  create write test debug deploy automate model simulate study make research develop tune`);
const VS_PICK = w(`builds designs trains learns solves predicts codes ships trades analyses analyzes optimizes generates
  detects explores creates writes tests debugs deploys automates models simulates studies makes researches develops tunes`);

const okWord = (x: string): boolean => /^[a-z0-9]{1,9}$/.test(x);
const uniq = (xs: string[]): string[] => [...new Set(xs.filter(okWord))];

export const CONT: ReadonlySet<string> = new Set<string>([
  ...VERB_BASE, ...VERB_S, ...VERB_ING, ...VERB_ED, ...NOUN_SG, ...NOUN_PL, ...ADJ, ...ADV, ...MISC, ...LINK,
  ...PL_PICK, ...ROLE_PICK, ...VB_PICK, ...VS_PICK, ...ENDING,
].filter(okWord));

const inCont = (xs: string[]): readonly string[] => uniq(xs).filter((x) => CONT.has(x));
export const NOUNS_PL: readonly string[] = inCont(PL_PICK);
export const NOUNS_ROLE: readonly string[] = inCont(ROLE_PICK);
export const VERBS_BASE: readonly string[] = inCont(VB_PICK);
export const VERBS_S: readonly string[] = inCont(VS_PICK);
export const LINKERS: readonly string[] = inCont(LINK);

/** Never offered by the fallback's résumé-chunk pass (names are added at runtime from the profile). */
export const FALLBACK_EXCLUDE: ReadonlySet<string> = new Set<string>([
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
  'indian', 'institute', 'technology', 'guwahati', 'iit', 'iitg', 'india', 'assam',
  'cbse', 'fec', 'cgpa', 'levup', 'kriti', 'cvm', 'github', 'linkedin', 'codeforces', 'email', 'com', 'ac', 'www', 'http', 'https',
]);
