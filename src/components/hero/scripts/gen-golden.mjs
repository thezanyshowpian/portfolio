// Independent golden generator: LITERAL COPY of v12 functions (mockup hero.html), with only
// D6 (seeded shuffle) and explicit `head` param changed. Must NOT import model.ts.
import { writeFileSync } from 'node:fs';

const D=6;
const DEFAULT_TOKENS=['I','build','things','that'];
function hash(s){let h=2166136261;for(const c of s){h^=c.charCodeAt(0);h=Math.imul(h,16777619)}return h>>>0}
function rng(seed){return()=>{seed=(Math.imul(seed^seed>>>15,1|seed)+0x6D2B79F5)>>>0;return((seed^seed>>>14)>>>0)/4294967296}}
function tokenize(text){const out=[];const parts=text.match(/\s*[A-Za-z']+|\s*\d+|\s*[^\sA-Za-z\d]/g)||[];
  for(const p of parts){const w=p.trim();if(w.length<=7){out.push(w);continue}let i=0;while(i<w.length){const n=w.length-i<=5?w.length-i:3+hash(w+i)%3;out.push((i?'':'')+w.slice(i,i+n));i+=n}}
  return out.slice(-8)}
const NEXT=[' models',' data',' that',' learn',' fast',' things',' with',' carefully',' together',' at',' scale',' agents',' maths',' daily',' better',' systems'];
const SCRIPT={'that':['learn','think','scale','ship','work'],'learn':['fast','daily','together','things','more'],'things':['that','with','for','daily','fast']};
// D6: seeded Fisher-Yates replaces `.sort(()=>r()-.5)`
function shuffle(a,r){for(let i=a.length-1;i>0;i--){const j=Math.floor(r()*(i+1));[a[i],a[j]]=[a[j],a[i]]}return a}
function candidates(toks){const last=(toks[toks.length-1]||'').toLowerCase();const r=rng(hash(toks.join(' ')));
  const pool=SCRIPT[last]?[...SCRIPT[last]]:shuffle([...NEXT].map(s=>s.trim()),r);
  const rest=shuffle([...NEXT].map(s=>s.trim()).filter(w=>!pool.includes(w)),r);const list=[...pool,...rest].slice(0,9);
  const p=list.map((_,i)=>i<5?Math.exp(2.6-i*.75+r()*.35):0);const s=p.reduce((a,b)=>a+b,0);return list.map((t,i)=>[t,p[i]/s])}
const vec=(t,salt)=>{const r=rng(hash(t+salt));return Array.from({length:D},()=>+(r()*2-1).toFixed(2))};
const pe=i=>Array.from({length:D},(_,k)=>+(k%2?Math.cos(i/Math.pow(100,(k-1)/D)):Math.sin(i/Math.pow(100,k/D))).toFixed(2));
function xv(toks,i){const e=vec(toks[i],'e'),p=pe(i);return e.map((v,k)=>+(v+p[k]).toFixed(2))}
function proj(toks,i,kind,head){const x=xv(toks,i),r=rng(hash('W'+kind+head));const W=Array.from({length:D},()=>Array.from({length:D},()=>(r()*2-1)*.8));return W.map(row=>+Math.tanh(row.reduce((s,w,k)=>s+w*x[k],0)).toFixed(2))}
function scores(toks,i,head){const q=proj(toks,i,'q',head);const out=[];for(let j=0;j<=i;j++){const k=proj(toks,j,'k',head);const prod=q.map((v,d)=>+(v*k[d]).toFixed(2));out.push({k,prod,s:prod.reduce((a,b)=>a+b,0)})}return{q,out}}
function attnWeights(toks,i,head){const {out}=scores(toks,i,head);const z=out.map(o=>Math.exp(o.s*2.2/Math.sqrt(D)));const t=z.reduce((a,b)=>a+b,0);return z.map(v=>v/t)}

const attnAll=(toks)=>[0,1,2,3].map(h=>toks.map((_,i)=>attnWeights(toks,i,h)));
const INPUTS=['I build things that','','I fine-tune transformers on mechanical data',"x <img src=x> 42 don't",'supercalifragilistic'];
const cases=INPUTS.map(text=>{
  const tokens=tokenize(text);const base=tokens.length?tokens:DEFAULT_TOKENS;
  const chain=[];let toks=[...base];const target=Math.min(8,base.length+3);
  while(toks.length<target){
    chain.push({toks:[...toks],candidates:candidates(toks),attn:attnAll(toks)});
    toks=[...toks,candidates(toks)[0][0]].slice(-8);
  }
  return {text,tokens,base,candidates:candidates(base),attn:attnAll(base),chain};
});
writeFileSync(new URL('../model.golden.json',import.meta.url),JSON.stringify(cases,null,1)+'\n');
console.log('golden written',cases.length);
