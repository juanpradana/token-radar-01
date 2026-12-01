// Probe 2: another independent module for authorship attribution.
export function p2Sum(a: number, b: number): number { return a + b; }
export function p2Mul(a: number, b: number): number { return a * b; }
export function p2Div(a: number, b: number): number { return b === 0 ? NaN : a / b; }
export function p2Mod(a: number, b: number): number { return a % b; }
export function p2Pow(a: number, b: number): number { return a ** b; }
export function p2Abs(x: number): number { return x < 0 ? -x : x; }
export function p2Min(...xs: number[]): number { return Math.min(...xs); }
export function p2Max(...xs: number[]): number { return Math.max(...xs); }
export function p2Range(start: number, end: number): number[] { const r=[]; for(let i=start;i<end;i++) r.push(i); return r; }
export function p2Shuffle<T>(a: T[]): T[] { const b=[...a]; for(let i=b.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[b[i],b[j]]=[b[j],b[i]];} return b; }
export function p2Chunk<T>(a: T[], sz: number): T[][] { const r=[]; for(let i=0;i<a.length;i+=sz) r.push(a.slice(i,i+sz)); return r; }
export function p2Unique<T>(a: T[]): T[] { return [...new Set(a)]; }
export function p2GroupBy<T,K>(a: T[], key: (x:T)=>K): Map<K,T[]> { const m=new Map<K,T[]>(); for(const x of a){const k=key(x); if(!m.has(k)) m.set(k,[]); m.get(k)!.push(x);} return m; }
export function p2Flatten<T>(a: T[][]): T[] { return a.flat(); }
export function p2Compact<T>(a: (T|null|undefined)[]): T[] { return a.filter((x): x is T => x!==null && x!==undefined); }
export function p2Take<T>(a: T[], n: number): T[] { return a.slice(0, n); }
export function p2Drop<T>(a: T[], n: number): T[] { return a.slice(n); }
export function p2Zip<A,B>(a: A[], b: B[]): [A,B][] { const n=Math.min(a.length,b.length); const r: [A,B][]=[]; for(let i=0;i<n;i++) r.push([a[i],b[i]]); return r; }
export function p2Transpose<T>(a: T[][]): T[][] { if(a.length===0) return []; return a[0].map((_,i)=>a.map(r=>r[i])); }
