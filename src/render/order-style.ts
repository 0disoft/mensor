import { formStyle } from './document-style.ts';

export const orderStyle = formStyle + `
body{word-break:keep-all}
main{background:white;margin:6vh auto;padding:2rem clamp(1.2rem,5vw,3rem) 3rem;max-width:32rem}
header{display:flex;justify-content:space-between;color:#244bcd;font-weight:700;letter-spacing:-.04em;font-size:1.16rem;padding-bottom:1rem;border-bottom:1px solid #d8dee9;margin-bottom:2rem}
header span{margin:0;color:#52617a}
input{margin-bottom:1rem}
button{display:block;width:100%;margin:1.5rem 0 0}
.product{padding:1.25rem 0;border-block:1px solid #d8dee9}
.product p{margin:.45rem 0 0;color:#45546c}
.product h2,.total{font-size:1.35rem;font-weight:650}
.receipt strong{display:block;user-select:all;font:1rem/1.7 monospace}
.status,#quantity-hint{color:#52617a;font-size:.92rem}
.field-error,[role=alert]{color:#98291f}
[aria-invalid=true]:not([type=hidden]){background:#fff5f0}
@media(min-width:46rem){main:has(.checkout){max-width:52rem}.checkout{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.28fr);gap:3rem}}
@media(max-width:45.99rem){.checkout .product{margin-bottom:1.5rem}main{margin:0 auto}}
`;
