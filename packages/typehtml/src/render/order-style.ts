import { controls } from './document-style.ts';

export const orderStyle = controls + `
body{word-break:keep-all}
main{padding:0 clamp(1.15rem,5vw,3rem) 3rem;max-width:37rem;margin:clamp(0rem,5vh,4rem) auto}
header,.product,.receipt{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:.5rem 1rem}
header{color:#00665b;font-weight:800;letter-spacing:-.06em;font-size:1.25rem;padding:1.1rem 0;border-bottom:2px solid #244742;margin-bottom:2rem}
header span,.status,.checkout #quantity-hint{font-size:.94rem;color:#465b59;font-weight:500;letter-spacing:normal}
h1{font-size:clamp(1.85rem,5vw,2.5rem);margin-bottom:1rem}
h2{font-size:1.15rem}
p{margin-bottom:1.3rem}
form,.product{margin-top:1.75rem}
input{margin-bottom:1.1rem}
button{display:block;width:100%;margin:1.6rem 0 0}
.product,.total{padding:1.25rem 0;border-block:1px solid #bdcec6;margin-bottom:1.6rem}
.product p{margin:0;font-weight:650;color:#00665b;font-variant-numeric:tabular-nums}
main:has(#begin-draft) .product{display:grid;gap:.45rem}
main:has(#begin-draft) .product p{font-size:clamp(1.4rem,4vw,1.85rem)}
main:has(#begin-draft) .guide{color:#465b59}
form[action="/login"] #tenantId{margin-bottom:1.7rem}
form[action="/login"] label[for=subjectId]{padding-top:1.3rem;border-top:1px solid #d2ddd7}
main:has(.receipt){background:#fff;padding-bottom:1.4rem}
.receipt{border-bottom:1px dashed #91a8a0;padding-bottom:1rem}
.receipt strong{min-width:0}
main:has(.receipt) .status{font-weight:650}
@media(min-width:49rem){
main:has(.checkout){max-width:57rem}
.checkout{display:grid;grid-template-columns:minmax(0,4fr) minmax(0,5fr);column-gap:3rem;align-items:start}
.checkout h1,.checkout section{grid-column:1/-1}
.checkout section{grid-row:2}
.checkout .product,.checkout form{grid-row:3;min-width:0;margin-top:1rem}
.checkout .product{display:block;border-block:0;border-left:3px solid #00665b;padding:.35rem 0 .35rem 1.25rem}
.checkout .product p{margin-top:.65rem;font-size:1.25rem}
}
.total{font-size:clamp(1.45rem,5vw,2rem);letter-spacing:-.03em;font-weight:700;color:#00665b}
.receipt strong{user-select:all;font:1rem/1.7 monospace}
.checkout #quantity-hint{margin-bottom:.75rem}
.checkout #quantity{max-width:9rem;font-size:1.3rem;font-weight:600;text-align:center}
.field-error,[role=alert]{color:#98291f}
.checkout .field-error{margin-top:-.55rem}
[aria-invalid=true]{background:#fff5f0}
section p{margin:.5rem 0 0}
main>p[role=alert]{border-left:3px solid currentColor;padding-left:1rem}
.guide{line-height:1.75}
h1+.status{margin:-.25rem 0 1.5rem}
main>p[role=alert]+.guide{padding:1rem 1.15rem;background:#fff4e7;color:#653800}
.return a{display:inline-flex;align-items:center;min-height:46px;font-weight:650;background:#00665b;color:white;text-decoration:none;padding:.65rem 1.4rem;border-radius:.45rem}
.return a:hover{background:#004e45}
@media print{body{background:white}main{margin:0}.return{display:none}}
@media(max-width:38rem){main{margin-top:0}}
`;
