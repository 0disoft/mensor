import { base } from './document-style.ts';

export const purchaseHead = `<meta name="viewport" content="width=device-width,initial-scale=1">
<style>${base}
main{max-width:45rem;margin:clamp(0rem,5vh,4rem) auto;padding:0 clamp(1.15rem,5vw,3rem) 3rem}
header,.columns,.line,footer{display:flex;align-items:center;justify-content:space-between;gap:1rem}
header{padding:1.1rem 0;border-bottom:2px solid #244742;color:#465b59;font-size:.92rem;margin-bottom:2rem}
header strong{font-size:1.25rem;font-weight:800;letter-spacing:-.06em;color:#00665b}
h1{font-size:clamp(1.9rem,5vw,2.6rem);margin-bottom:.65rem}
.intro{margin-bottom:1.65rem}
.intro p,footer p{color:#465b59}
.columns{border-bottom:2px solid #244742;padding:.6rem 0;color:#435753;font-size:.9rem;font-weight:600}
.line{min-height:4.5rem;padding:.65rem .5rem;border-bottom:1px solid #bfcdc7;font-size:1.12rem;font-weight:600}
.line:focus-within{background:#e6f3ed}
.line:has([aria-invalid=true]){border-color:#a33522;background:#fff4ed}
.line:has(:target){box-shadow:inset 3px 0 #a33522}
.columns{padding-inline:.5rem}
main:has(dl) .columns{border-bottom:1px solid #244742}
dl .line{border-bottom-style:dashed}
dl dd{font-size:1.35rem;font-weight:700}
dl+footer a{background:#e3eeea;color:#00564d}
dl+footer a:hover{background:#004e45;color:#fff}
@media(min-width:58rem){
main:has([role=alert]){max-width:65rem;display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);column-gap:3rem;align-items:start}
header{grid-column:1/-1}
main:has([role=alert]) form{grid-area:2/2/5;min-width:0}
main:has([role=alert]){grid-template-rows:auto auto auto 1fr}
main:has([role=alert]) h1{font-size:2.1rem}
}
.line:has(dd){min-height:4rem}
dd{user-select:all}
label{cursor:pointer;flex:1}
input,dd,.columns span:last-child{width:6rem;text-align:center}
input,dd{font:550 1.15rem/1.4 system-ui,sans-serif;font-variant-numeric:tabular-nums;color:inherit}
input{border:1px solid #819790;border-radius:5px;padding:.6rem .45rem;background:white;min-height:48px}
input:hover{border-color:#00665b}
input:target{outline:3px solid #2759de;outline-offset:3px}
footer{margin-top:1.8rem;flex-wrap:wrap}
footer p{font-size:.91rem;flex:1 1 13rem}
footer a{display:inline-flex;justify-content:center;align-items:center;border-radius:.45rem;text-decoration:none;font-weight:650;padding:.75rem 1.4rem}

[role=alert]{border-left:3px solid #a33522;padding:.75rem 1rem 0;background:#fff0eb;color:#912419;margin-bottom:1.5rem}
[role=alert] a{display:block;color:inherit;padding:.55rem 0}
[aria-invalid=true]{border-color:#a33522;background:#fff6f2}
label small{display:block;color:#9c301e;font-size:.875rem;font-weight:500}
@media(max-width:38rem){main{margin-top:0}.line{min-height:4.5rem}}
@media(max-width:32rem){footer{display:grid;grid-template-columns:minmax(0,1fr);margin-top:1.4rem}}
@media print{main{display:block;margin:0}.intro{margin-block:2rem}footer a,button{display:none}footer p{flex-basis:100%}}
</style>`;
