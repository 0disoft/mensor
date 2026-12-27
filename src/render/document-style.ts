// Standalone pages only. Embeddable controls inherit the host's styles.
export const base = `
*{box-sizing:border-box}
body{margin:0;color:#142e2e;background:#f7faf8;font:16px/1.52 system-ui,sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
h1,h2,h3,p,pre,dl,dd{margin:0}
h1,h2,h3{line-height:1.18;letter-spacing:-.035em}
h1{font-weight:680;text-wrap:balance;font-size:clamp(1.9rem,4vw,3rem)}
h2{font-size:1.45rem}
a{color:#00665b;text-underline-offset:.2em}
:focus-visible{outline:3px solid #2759de;outline-offset:4px}
code,pre{font:.91em/1.55 Consolas,monospace;white-space:pre-wrap}
@media print{body{background:white}tr,h2,h3{break-inside:avoid}h2,h3{break-after:avoid}}
`;

export const reportStyle = base + `
body{max-width:74rem;padding:0 clamp(1rem,5vw,4rem) 4rem;margin:auto}
header{display:flex;justify-content:space-between;align-items:center;gap:1rem;padding:1.25rem 0;border-bottom:2px solid #244742;margin-bottom:2rem;color:#516462;font-size:.875rem}
header strong{font-size:1.25rem;color:#00665b;font-weight:800;letter-spacing:-.06em}
h1{margin-bottom:.75rem;letter-spacing:-.05em}
main>h2,h3,caption{font-size:1.1rem;font-weight:650;text-align:left;margin:1.6rem 0 .65rem}
p,footer{color:#465b59;max-width:80ch}
footer{margin-top:2rem;padding-top:1rem;border-top:1px solid #cdd6e4;font-size:.92rem}
section+section{padding-top:2rem;border-top:2px solid #244742}
section{margin-top:2rem;scroll-margin:1rem}
nav{display:flex;flex-wrap:wrap;gap:.5rem 1.4rem;margin-top:1rem}
nav a{padding:.3rem 0}
section:target h2{color:#00665b}
.route{margin:.45rem 0 1rem;color:#00665b;font-weight:600}
dl{display:flex;gap:1rem 2rem;flex-wrap:wrap}
dt,thead{font-size:.81rem;color:#435753;font-weight:600}
dd{font-size:.98rem;font-variant-numeric:tabular-nums}
.summary{margin-top:1rem;font-weight:600}
table{border-collapse:collapse;table-layout:fixed;width:100%;text-align:left}
thead{background:#e3eeea}
th,td{padding:.7rem .85rem;vertical-align:top;border-bottom:1px solid #d5dcd6}
thead th:first-child{width:21%}thead th:nth-child(2){width:26%}
tbody{font-size:.94rem}
tbody tr:hover{background:#eff4ef}
th code{color:#00665b;font-weight:700}
td pre{text-align:left;tab-size:2}
.limits dt code{font-size:.9rem}
section>dl dd{min-width:0}
section>pre{border-left:3px solid #94a69f;padding-left:1rem}
[data-state=pass]{color:#076348}
[data-state=block]{color:#ad2c20}
[data-state=unknown]{color:#884800}
h1[data-state]:first-letter{text-transform:uppercase}
@media(max-width:42rem){
header{margin-bottom:1.4rem}
dl{display:grid;gap:.6rem}
table:not(#matrix),table:not(#matrix) :is(tbody,thead){display:block}
table:not(#matrix) caption{display:block}
th,td{padding:.55rem 0;border:0}
table:not(#matrix) tr{display:grid;grid-template-columns:46% 54%;border-bottom:1px solid #cdd6e4}
thead th:first-child,thead th:nth-child(2){width:auto}
tr>*{padding-inline:.4rem}
table:not(#matrix) tr>:last-child{grid-column:1/-1;padding-top:0}
thead tr>:last-child{font-weight:500}
}
`;

export const controls = base + `
section[role=alert],section[data-typehtml-error-summary]{padding:.9rem 1rem;border-left:4px solid #b72c1e;background:#fff0eb;color:#912419;margin-bottom:1.5rem}
section a{color:inherit}
label,legend{display:block;font-weight:600;padding:0;margin-bottom:.4rem}
input,textarea,select,button{font:inherit;max-width:100%;accent-color:#00665b}
input:not([type=checkbox],[type=radio],[type=hidden]),textarea,select{display:block;width:100%;border:1px solid #82988f;background:white;color:inherit;border-radius:.4rem;padding:.65rem .8rem}
[aria-describedby$="-error"]{box-shadow:0 0 0 2px #b72c1e}
button{min-height:48px;border:0;border-radius:.45rem;background:#00665b;color:white;font-weight:600;padding:.75rem 1.45rem;cursor:pointer;margin:.25rem .6rem .25rem 0}
button:hover{filter:brightness(.91)}
section[role=alert] p:last-child{margin-bottom:0}
:target:is(input,select,textarea){outline:3px solid #2759de;outline-offset:3px}
input,textarea,select,fieldset{scroll-margin:2rem}
input:not([type=checkbox],[type=radio],[type=hidden]),select{min-height:48px}
button:active{background:#003f37}
`;

const formLayout = controls + `
main{max-width:39rem;margin:clamp(1rem,7vh,5rem) auto;padding:clamp(1.25rem,4vw,3rem);border-top:3px solid #00665b}
h1{font:680 clamp(1.95rem,4vw,2.6rem)/1.15 system-ui,sans-serif;letter-spacing:-.045em;margin-bottom:1.4rem}
main>h1+p:not([role]){color:#465b59;margin-bottom:2rem}
main>h1+form{border-top:1px solid #b9c9c2;padding-top:1.5rem}
main>p[role=alert]:not(:empty){border-left:3px solid currentColor;padding:.5rem 1rem;color:#942e1a}
p:empty{display:none}
p,fieldset{margin:0 0 1.35rem}
@media(max-width:38rem){main{margin:auto}}
@media(max-width:32rem){button{width:100%;margin-inline:0}main{padding:1.5rem 1.15rem}}
`;

const formStyle = formLayout + `
h2{font-size:1.1rem}
ul{margin:.5rem 0 0;padding-left:1.25rem}
fieldset{min-width:0;border:0;padding:0}
fieldset label{font-weight:400}
input:is([type=checkbox],[type=radio]){width:1.2rem;height:1.2rem;vertical-align:middle;margin:0 .35rem 0 0}
span{display:block;margin-top:.35rem;font-size:.92rem;color:#516462}
span[id$="-error"],ul[id$="-error"]{color:#aa281b}
button+button{background:#e3eeea;color:#17332f}
p[id$="-error"]{color:#98291f;margin-top:-1rem}
#quantity-hint{font-size:.92rem;color:#465b59}
main>p:last-child{margin-bottom:0}
main>p:last-child:not(:first-of-type){font-weight:600}
form>label+button{margin-top:1rem}
@media(min-width:52rem){
main:has(>section:is([role=alert],[data-typehtml-error-summary])+form){max-width:62rem;display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);column-gap:2rem;align-items:start}
main>h1{grid-column:1/-1}
main:has(>section+form)>p{grid-column:1/-1}
main:has(>section+form)>form{min-width:0}
main>section:has(+form){position:sticky;top:1rem;max-height:calc(100vh - 2rem);overflow:auto}
main>section li a{display:inline-block;padding:.35rem 0}
}
`;

function head(style: string) {
  return `<meta name="viewport" content="width=device-width, initial-scale=1"><style>${style}</style>`;
}

export const formHead = head(formStyle);
export const greetingStyle = formStyle + `
#greeting [aria-describedby$="-error"]{box-shadow:none}
#greeting p:has(+ #name-error:not(:empty)) input,#greeting p:has(+ #quantity-hint + #quantity-error:not(:empty)) input{box-shadow:0 0 0 2px #b72c1e}
#greeting p:has(+ #quantity-hint){margin-bottom:.4rem}
#greeting #quantity{max-width:9rem;text-align:center}
#greeting #quantity-hint{margin-bottom:1.5rem}
@media(min-width:36rem){
#greeting{display:grid;grid-template-columns:minmax(0,1fr) 10rem;gap:.4rem 1.4rem;align-items:start}
#greeting p{margin:0}
#greeting p:has(#quantity){grid-area:1/2}
#greeting #quantity-hint{grid-area:2/2;margin:0}
#greeting #name-error{grid-area:2/1}
#greeting #quantity-error{grid-area:3/2}
#greeting button{grid-column:1/-1;justify-self:start;margin-top:1rem}
}
`;
export const greetingHead = head(greetingStyle);
export const singleHead = head(formLayout + `
#single-request input{margin-top:.5rem}
#single-request button{margin-top:1rem}
@media(min-width:36rem){
#single-request{display:flex;align-items:end;gap:1rem;flex-wrap:wrap}
#single-request label{margin:0;flex:1 1 12rem}
#single-request button{margin:0}
}
`);

export const releaseStyle = `
body{background:#f7faf8}
#decision h1{color:#142e2e}
.summary{display:flex;flex-wrap:wrap;gap:.4rem 2rem}
.comparison{margin:2.4rem 0}
button{background:#00665b;border:0;border-radius:.45rem;color:white;font:600 .92rem system-ui;padding:.75rem 1rem;cursor:pointer;min-height:44px}
button:hover{background:#004e45}
#decision+button{margin-top:1rem}
[role=group]{display:flex;flex-wrap:wrap;gap:.25rem;margin-bottom:.75rem}
button[aria-pressed=false],.route+button{background:transparent;color:#00665b}
button[aria-pressed=false]:hover,.route+button:hover{background:#e3eeea}
#matrix{border-top:2px solid #244742}
#matrix caption{font-size:1.3rem;margin:0 0 1rem}
#matrix th:first-child{width:15%}
#matrix th:nth-child(2){width:27%}
#matrix th:nth-child(3){width:13%}
#matrix th a{color:inherit}
#matrix small{display:block;color:#465b59;margin-top:.25rem}
#matrix strong[data-state]{text-transform:capitalize}
#matrix section{margin:0;scroll-margin:6rem}
#matrix p+p{border-top:1px solid #bdcec6;padding-top:.8rem;margin-top:.8rem}
#matrix nav{font-size:.88rem;margin-top:.45rem}
.route{display:block;word-break:break-all;user-select:all;font-weight:400;margin:.35rem 0 0}
.route+button{text-decoration:underline;padding:.4rem 0;text-underline-offset:.2em}
@supports selector(:has(*)){
#matrix tr:has(:target){background:#e3eeea}
.comparison:has(button[aria-pressed=true]:not([value=all])) nav,#matrix section:not(.initial,:target) nav,#matrix:has(:target) section:not(:target) nav{display:none}
}
@media(min-width:54rem){
main:has(#decision+button){display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:0 1.5rem}
main>:is(.comparison,table,h2,p){grid-column:1/-1}
#decision+button{margin:0}
}
@media screen and (max-width:53.99rem){
#matrix,#matrix caption,#matrix tbody{display:block}
#matrix caption{margin-top:1rem}
#matrix thead{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
#matrix tr:not([hidden]){display:grid;grid-template-columns:1fr auto;padding:.8rem 0;border-bottom:1px solid #bdcec6}
#matrix tr>:is(th,td):nth-child(n){width:auto;border:0;padding:.25rem .4rem}
#matrix td:nth-child(3){grid-area:1/2}
#matrix td:nth-child(even){grid-column:1/-1}
[role=group] button{padding:.55rem}
}
@media print{#matrix nav,button{display:none}#matrix tr[hidden]{display:table-row}}
`;

export const catalogStyle = `
.directory{display:grid;grid-template-columns:minmax(12rem,22%) minmax(0,1fr);gap:clamp(2rem,5vw,4rem);margin-top:2.6rem}
.directory>nav{position:sticky;top:1rem;margin:0;display:block;align-self:start;max-height:calc(100vh - 2rem);overflow:auto;border-top:2px solid #00665b}
.directory>nav strong,.directory>nav a{display:block;padding:.6rem .4rem;border-bottom:1px solid #d5dcd6}
.directory>nav a{font:500 .92rem/1.5 Consolas,monospace;text-decoration:none}
.directory>nav a:hover,.directory>nav a:focus-visible{background:#e3eeea;outline-offset:-3px}
.directory section:first-child{margin-top:0}
.directory>nav small{display:block;color:#465b59;margin-top:.25rem;font-size:.8rem}
section>nav{font-size:.92rem;margin:.6rem 0 0}
section>nav a,.back{display:inline-flex;align-items:center;min-height:44px}
section>h2{font-size:1.65rem}
section table,section h3{scroll-margin-top:1rem}
section table:target caption,section h3:target{color:#00665b;text-decoration:underline;text-underline-offset:.25em}
section caption{margin-top:.6rem}
section>dl:not(.limits){display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr))}
section td pre{font-size:.87rem}
@media(min-width:42.01rem){section thead th{position:sticky;top:0;background:#e3eeea}}
@media(max-width:55rem){.directory>nav small{display:none}}
section:target h2{text-decoration:underline;text-underline-offset:.2em}
.route code{user-select:all}
section>dl:not(.limits){padding-bottom:1.25rem;border-bottom:1px solid #bdcec6}
.back{margin-top:1.25rem;font-size:.9rem}
.limits{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,12rem),1fr));border-block:1px solid #d5dcd6;padding:.8rem 0;justify-content:space-between;gap:1rem}
.limits dd{font-weight:600}
@media(max-width:55rem),print{.directory{display:block}.directory>nav{position:static;max-height:none;display:flex;gap:0 1rem;margin-bottom:1.6rem}}
@media(max-width:42rem){.limits{grid-template-columns:1fr;gap:.4rem}.limits>div{display:flex;align-items:baseline;justify-content:space-between;gap:.5rem}}
@media print{.back,.directory>nav{display:none}}
`;
