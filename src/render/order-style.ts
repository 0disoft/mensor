import { controls } from './document-style.ts';

export const orderStyle = controls + `
body{word-break:keep-all}
main{padding:0 clamp(1.15rem,5vw,3rem) 3rem;max-width:39rem;margin:clamp(0rem,5vh,4rem) auto}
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
.product p{margin:0;font-weight:650;color:#00665b}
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
.status+p a{display:inline-flex;align-items:center;min-height:44px;font-weight:650}
@media(max-width:38rem){main{margin-top:0}}
`;
