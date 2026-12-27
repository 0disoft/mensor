import { formStyle } from './document-style.ts';

export const orderStyle = formStyle + `
body{word-break:keep-all}
main{padding:0 clamp(1.25rem,5vw,3rem) 3rem;max-width:34rem}
header{display:flex;align-items:center;justify-content:space-between;color:#00665b;font-weight:800;letter-spacing:-.06em;font-size:1.25rem;padding:1.1rem 0;border-bottom:2px solid #244742;margin-bottom:2.25rem}
header span{margin:0;color:#465b59;font-weight:500;letter-spacing:normal}
h1{font:700 clamp(1.9rem,5vw,2.45rem)/1.25 system-ui,sans-serif;text-wrap:balance}
input{margin-bottom:1.2rem}
button{display:block;width:100%;margin:1.5rem 0 0}
.product{padding:1.4rem 0;border-block:1px solid #bdcec6}
.product p{margin:.5rem 0 0;color:#465b59}
.product h2{font-size:1.3rem}
.total{padding-block:1rem;border-block:1px solid #bdcec6;font-size:1.6rem;letter-spacing:-.03em;font-weight:700;color:#00665b}
.receipt strong{display:block;user-select:all;font:1rem/1.7 monospace}
.status,#quantity-hint{color:#465b59;font-size:.94rem}
#quantity-hint{margin-bottom:.8rem}
#quantity{font-size:1.25rem;font-weight:600}
.field-error,[role=alert]{color:#98291f}
[aria-invalid=true]:not([type=hidden]){background:#fff5f0}
@media(min-width:46rem){main:has(.checkout){max-width:56rem}.checkout{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.25fr);gap:clamp(3rem,7vw,6rem)}.checkout .product{border-bottom:0}.checkout label{font-size:1.2rem}}
@media(max-width:45.99rem){.checkout .product{margin-bottom:1.5rem}main{margin:0 auto}header{margin-bottom:1.65rem}}
`;
