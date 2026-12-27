// Standalone pages only. Embeddable controls inherit the host's styles.
export const base = `
*{box-sizing:border-box}
body{margin:0;color:#142e2e;background:#faf9f5;font:16px/1.52 system-ui,sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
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

export const formStyle = base + `
main{max-width:35rem;margin:clamp(1rem,8vh,6rem) auto;padding:clamp(1.25rem,4vw,3rem)}
h1{font:500 clamp(2.15rem,5vw,3.15rem)/1.08 Georgia,serif;letter-spacing:-.045em;margin-bottom:1.4rem}
main>h1+p:not([role]){color:#465b59;margin-bottom:2rem}
main>h1+form{border-top:1px solid #b9c9c2;padding-top:1.5rem}
h2{font-size:1.1rem}
section[role=alert],section[data-typehtml-error-summary]{padding:.9rem 1rem;border-left:4px solid #b72c1e;background:#fff0eb;color:#912419;margin-bottom:1.5rem}
ul{margin:.5rem 0 0;padding-left:1.25rem}
section a{color:inherit}
p,fieldset{margin:0 0 1.35rem}
fieldset{min-width:0;border:0;padding:0}
label,legend{display:block;font-weight:600;padding:0;margin-bottom:.4rem}
fieldset label{font-weight:400}
input,textarea,select,button{font:inherit;max-width:100%;accent-color:#00665b}
input:not([type=checkbox],[type=radio],[type=hidden]),textarea,select{display:block;width:100%;border:1px solid #82988f;background:white;color:inherit;border-radius:.4rem;padding:.65rem .8rem}
input:is([type=checkbox],[type=radio]){width:1.2rem;height:1.2rem;vertical-align:middle;margin:0 .35rem 0 0}
[aria-describedby$="-error"]{box-shadow:0 0 0 2px #b72c1e}
#greeting [aria-describedby$="-error"]{box-shadow:none}
#greeting p:has(+ #name-error:not(:empty)) input,#greeting p:has(+ #quantity-hint + #quantity-error:not(:empty)) input{box-shadow:0 0 0 2px #b72c1e}
span{display:block;margin-top:.35rem;font-size:.92rem;color:#516462}
span[id$="-error"],ul[id$="-error"]{color:#aa281b}
button{min-height:48px;border:0;border-radius:.45rem;background:#00665b;color:white;font-weight:600;padding:.75rem 1.45rem;cursor:pointer;margin:.25rem .6rem .25rem 0}
button+button{background:#e3eeea;color:#17332f}
button:hover{filter:brightness(.91)}
#greeting p:has(+ #quantity-hint){margin-bottom:.4rem}
#greeting #quantity{max-width:9rem;text-align:center}
#greeting #quantity-hint{margin-bottom:1.5rem}
main>p[role=alert]:not(:empty){border-left:3px solid currentColor;padding:.5rem 1rem;color:#942e1a}
section[role=alert] p:last-child{margin-bottom:0}
:target:is(input,select,textarea){outline:3px solid #2759de;outline-offset:3px}
input,textarea,select,fieldset{scroll-margin:2rem}
p[id$="-error"]{color:#98291f;margin-top:-1rem}
p:empty{display:none}
#quantity-hint{font-size:.92rem;color:#465b59}
main>p:last-child{margin-bottom:0}
main>p:last-child:not(:first-of-type){font-weight:600}
form>label+button{margin-top:1rem}
@media(min-width:52rem){
main:has(>section:is([role=alert],[data-typehtml-error-summary])+form){max-width:62rem;display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);column-gap:2rem;align-items:start}
main>h1{grid-column:1/-1}
main:has(>section+form)>p{grid-column:1/-1}
main:has(>section+form)>form{min-width:0}
}
@media(max-width:38rem){main{margin:auto}}
@media(max-width:32rem){button{width:100%;margin-inline:0}main{padding:1.5rem 1.15rem}}
`;

export const formHead = `<meta name="viewport" content="width=device-width, initial-scale=1"><style>${formStyle}</style>`;

export const releaseStyle = `
.comparison{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);gap:clamp(2rem,5vw,4.5rem);align-items:start;margin:2.4rem 0}
#decision h1{margin-bottom:.35rem}
.summary{display:flex;flex-wrap:wrap;gap:.35rem 2rem}
.summary p[data-state=block]{color:#a02d1c}
.summary p[data-state=unknown]{color:#805000}
#matrix caption{margin:0;padding-bottom:1rem}
#matrix th,#matrix td{padding:0;vertical-align:middle;text-align:center;border:1px solid #bdcec6}
#matrix th{font-size:.84rem;padding:.6rem .2rem;background:#eef1eb}
#matrix th:first-child{width:25%}
#matrix thead th:not(:first-child){width:auto}
#matrix a{display:block;padding:1.1rem .15rem;text-decoration:none;font-size:.9rem;background:#e1f0e8;text-transform:capitalize}
#matrix a[data-state=block]{background:#fbe5de}
#matrix a[data-state=unknown]{background:#fff0d0}
#matrix a:hover,#matrix a:focus-visible{outline:2px solid currentColor;outline-offset:-3px}
#matrix strong{display:block;color:#142e2e;font-size:1rem}
.pairs section{margin:0;padding:1.05rem 0;border-top:1px solid #bdcec6}
.pairs section:first-child{border-top:2px solid #244742}
.pairs h2{display:flex;justify-content:space-between;align-items:baseline;gap:.5rem;font-size:1.3rem;flex-wrap:wrap}
.pairs strong[data-state]{font:600 .94rem system-ui;text-transform:capitalize;letter-spacing:normal}
.pairs p{margin-top:.65rem}
.pairs h2+p{font-size:.9rem;margin-top:.2rem}
.pairs .clear{font-size:.92rem;margin:.3rem 0 0}
.pairs .route{margin:.5rem 0 0}
.pairs nav a{display:inline-flex;align-items:center;min-height:2.75rem}
.pairs nav{justify-content:space-between;font-size:.9rem;margin-top:.55rem}
.route{display:block;text-wrap:balance;word-break:break-all;user-select:all;padding:.65rem;background:#edf1eb}
button{background:#00665b;border:0;border-radius:.4rem;color:white;font:600 .92rem system-ui;padding:.8rem 1.25rem;margin-top:.7rem;cursor:pointer}
button:hover{background:#004e45}
.route+button{background:transparent;color:#00665b;margin-top:.1rem;padding:.55rem 0;text-decoration:underline;text-underline-offset:.2em}
@media(min-width:54rem){main:has(#decision+button){display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start}#decision+button{margin-left:1rem}main:has(#decision+button)>:nth-child(n+3){grid-column:1/-1}}
@media screen and (min-width:54rem) and (min-height:36rem){#matrix{position:sticky;top:1.5rem}}
@media screen{
@supports selector(:has(*)){
.pairs section:not(.initial):not(:target) nav,.pairs:has(:target) section:not(:target) nav{display:none}
.pairs section:target,.pairs:not(:has(:target)) .initial{box-shadow:-3px 0 #00665b}
.pairs section{padding-inline:1rem}
${[0,1,2,3].map(i => `.comparison:has(#pair-${i}:target) #matrix [href="#pair-${i}"],.comparison:not(:has(section:target)):has(#pair-${i}.initial) #matrix [href="#pair-${i}"]`).join(',')}{box-shadow:inset 0 0 0 2px #00665b}
}}
@media(max-width:53.99rem){.comparison{grid-template-columns:minmax(0,1fr);gap:1.6rem;margin:1.6rem 0}#matrix strong,#matrix th{font-size:clamp(.75rem,3.6vw,.92rem)}}
@media print{.comparison{display:block}.pairs nav,button{display:none}}
`;

export const catalogStyle = `
.directory{display:grid;grid-template-columns:minmax(12rem,22%) minmax(0,1fr);gap:clamp(2rem,5vw,4rem);margin-top:2.6rem}
.directory nav{position:sticky;top:1rem;margin:0;display:block;align-self:start;max-height:calc(100vh - 2rem);overflow:auto;border-top:2px solid #00665b}
.directory nav strong,.directory nav a{display:block;padding:.6rem .4rem;border-bottom:1px solid #d5dcd6}
.directory nav a{font:500 .92rem/1.5 Consolas,monospace;text-decoration:none}
.directory nav a:hover,.directory nav a:focus-visible{background:#e3eeea;outline-offset:-3px}
.directory section:first-child{margin-top:0}
section>h2{font-size:1.65rem}
section:target h2{text-decoration:underline;text-underline-offset:.2em}
.route code{user-select:all}
section>dl:not(.limits){padding-bottom:1.25rem;border-bottom:1px solid #bdcec6}
.back{display:inline-block;margin-top:1.25rem;font-size:.9rem}
.limits{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,10rem),1fr));border-block:1px solid #d5dcd6;padding:.8rem 0;justify-content:space-between;gap:1rem}
.limits dd{font-weight:600}
@media(max-width:55rem),print{.directory{display:block}.directory nav{position:static;max-height:none;display:flex;gap:0 1rem;margin-bottom:1.6rem}}
@media(max-width:42rem){.limits{grid-template-columns:1fr;gap:.4rem}.limits>div{display:flex;align-items:baseline;justify-content:space-between;gap:.5rem}}
@media print{.back,.directory nav{display:none}}
`;
