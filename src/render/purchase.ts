import { base } from './document-style.ts';

export const purchaseHead = `<meta name="viewport" content="width=device-width,initial-scale=1">
<style>${base}
main{margin:clamp(1rem,7vh,6rem) auto;padding:0 clamp(1.25rem,5vw,4rem);max-width:70rem;display:grid;grid-template-columns:2fr 3fr;gap:0 clamp(2rem,6vw,6rem);align-items:start}
header,.columns,.line,footer{display:flex;align-items:center;justify-content:space-between;gap:1rem}
header{grid-column:1/-1;padding:1.1rem 0;border-bottom:2px solid #244742;color:#465b59;font-size:.92rem;margin-bottom:clamp(2rem,8vh,5rem)}
header strong{font-size:1.25rem;font-weight:800;letter-spacing:-.06em;color:#00665b}
.intro{grid-column:1;grid-row:2/5}
h1{font:normal clamp(3rem,6vw,4.75rem)/1 Georgia,serif;letter-spacing:-.045em;margin:0 0 1.3rem}
.intro p,footer p{color:#465b59;text-wrap:balance}
.intro p{max-width:25ch;font-size:1.08rem}
main>:not(header,.intro){grid-column:2;min-width:0}
.columns{border-bottom:1.5px solid #244742;padding:.5rem 0;color:#435753;font-size:.9rem;font-weight:600}
.line{min-height:5.5rem;padding-block:.75rem;border-bottom:1px solid #bfcdc7;font-size:1.2rem;font-weight:600}
label{cursor:pointer;flex:1}
input,dd,.columns span:last-child{width:6rem;text-align:center}
input,dd{font:550 1.15rem/1.4 system-ui,sans-serif;font-variant-numeric:tabular-nums;color:inherit}
input{border:1px solid #819790;border-radius:5px;padding:.6rem .45rem;background:white;min-height:48px}
input:hover{border-color:#00665b}
input:target{outline:3px solid #2759de;outline-offset:3px}
footer{margin-top:1.8rem;flex-wrap:wrap}
footer p{font-size:.91rem;flex:1 1 13rem}
button,footer a{display:inline-flex;justify-content:center;align-items:center;border:0;border-radius:6px;background:#00665b;color:white;text-decoration:none;font:600 1rem/1.3 system-ui,sans-serif;padding:.95rem 1.5rem;cursor:pointer}
button:hover,footer a:hover{background:#004e45}
[role=alert]{border-left:3px solid #a33522;padding:.3rem 1rem;color:#912419;margin-bottom:1.5rem}
[role=alert] a{display:block;color:inherit;padding-top:.4rem}
[aria-invalid=true]{border-color:#a33522;background:#fff6f2}
label small{display:block;color:#9c301e;font-size:.875rem;font-weight:500}
@media(max-width:50rem){
main{display:block;max-width:36rem;margin:1rem auto}
header{margin-bottom:2rem}
h1{font-size:clamp(2.15rem,8vw,3rem);margin-bottom:.75rem}
.intro{margin-bottom:1.75rem}
.intro p{max-width:none;font-size:1rem}
.line{min-height:4.6rem}
}
@media(max-width:32rem){footer{display:grid;justify-content:stretch;margin-top:1.4rem}}
@media print{main{display:block;margin:0}.intro{margin-block:2rem}footer a,button{display:none}}
</style>`;
