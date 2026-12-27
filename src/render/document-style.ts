// Standalone pages only. Embeddable controls inherit the host's styles.
export const base = `
*{box-sizing:border-box}
body{margin:0;color:#192338;background:#f7f9fc;font:16px/1.52 system-ui,sans-serif;overflow-wrap:anywhere}
h1,h2,h3,p,pre,dl,dd{margin:0}
h1,h2,h3{line-height:1.18;letter-spacing:-.035em}
h1{font-weight:680;text-wrap:balance;font-size:clamp(1.9rem,4vw,3rem)}
h2{font-size:1.45rem}
a{color:#244bcd;text-underline-offset:.2em}
:focus-visible{outline:3px solid #2759de;outline-offset:4px}
code,pre{font:.91em/1.55 Consolas,monospace;white-space:pre-wrap}
@media print{body{background:white}tr,h2,h3{break-inside:avoid}h2,h3{break-after:avoid}}
`;

export const reportStyle = base + `
body{max-width:74rem;padding:0 clamp(1rem,5vw,4rem) 4rem;margin:auto}
header{display:flex;justify-content:space-between;align-items:center;gap:1rem;padding:1.25rem 0;border-bottom:2px solid #364569;margin-bottom:2rem;color:#52617a;font-size:.875rem}
header strong{font-size:1.15rem;letter-spacing:-.04em;color:#244bcd}
h1{margin-bottom:.75rem}
main>h2,h3,caption{font-size:1.1rem;font-weight:650;text-align:left;margin:1.6rem 0 .65rem}
p,footer{color:#465470;max-width:80ch}
footer{margin-top:2rem;padding-top:1rem;border-top:1px solid #cdd6e4;font-size:.92rem}
section+section{padding-top:2rem;border-top:2px solid #364569}
section{margin-top:2rem;scroll-margin:1rem}
nav{display:flex;flex-wrap:wrap;gap:.5rem 1.4rem;margin-top:1rem}
nav a{padding:.3rem 0}
section:target h2{color:#244bcd}
.route{margin:.45rem 0 1rem;color:#244bcd;font-weight:600}
dl{display:flex;gap:1rem 2rem;flex-wrap:wrap}
dt,thead{font-size:.81rem;color:#41506d;font-weight:600}
dd{font-size:.98rem;font-variant-numeric:tabular-nums}
.summary{margin-top:1rem;font-weight:600}
table{border-collapse:collapse;table-layout:fixed;width:100%;text-align:left}
thead{background:#eaf0fa}
th,td{padding:.7rem .85rem;vertical-align:top;border-bottom:1px solid #d9e0eb}
thead th:first-child{width:21%}thead th:nth-child(2){width:26%}
tbody{font-size:.94rem}
tbody tr:hover{background:#f0f4ff}
th code{color:#244bcd;font-weight:700}
td pre{text-wrap:balance}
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
main{border-top:5px solid #244bcd;background:white;max-width:38rem;margin:6vh auto;padding:clamp(1.25rem,4vw,3rem)}
h1{font-size:clamp(1.8rem,5vw,2.4rem);margin-bottom:1.75rem}
h2{font-size:1.1rem}
section[role=alert],section[data-typehtml-error-summary]{padding:.9rem 1rem;border-left:4px solid #b72c1e;background:#fff0eb;color:#912419;margin-bottom:1.5rem}
ul{margin:.5rem 0 0;padding-left:1.25rem}
section a{color:inherit}
p,fieldset{margin:0 0 1.35rem}
fieldset{min-width:0;border:0;padding:0}
label,legend{display:block;font-weight:600;padding:0;margin-bottom:.4rem}
fieldset label{font-weight:400}
input,textarea,select,button{font:inherit;max-width:100%;accent-color:#244bcd}
input:not([type=checkbox],[type=radio],[type=hidden]),textarea,select{display:block;width:100%;border:1px solid #82988f;background:white;color:inherit;border-radius:.4rem;padding:.65rem .8rem}
input:is([type=checkbox],[type=radio]){width:1.2rem;height:1.2rem;vertical-align:middle;margin:0 .35rem 0 0}
[aria-describedby$="-error"]{box-shadow:0 0 0 2px #b72c1e}
#greeting [aria-describedby$="-error"]{box-shadow:none}
#greeting p:has(+ #name-error:not(:empty)) input,#greeting p:has(+ #quantity-hint + #quantity-error:not(:empty)) input{box-shadow:0 0 0 2px #b72c1e}
span{display:block;margin-top:.35rem;font-size:.92rem;color:#52617a}
span[id$="-error"],ul[id$="-error"]{color:#aa281b}
button{border:0;border-radius:.45rem;background:#244bcd;color:white;font-weight:600;padding:.75rem 1.45rem;cursor:pointer;margin:.25rem .6rem .25rem 0}
button+button{background:#eaf0fa;color:#17332f}
button:hover{filter:brightness(.91)}
:target:is(input,select,textarea){outline:3px solid #2759de;outline-offset:3px}
input,textarea,select,fieldset{scroll-margin:2rem}
p[id$="-error"]{color:#98291f;margin-top:-1rem}
p:empty{display:none}
#quantity-hint{font-size:.92rem;color:#485974}
main>p:last-child{margin-bottom:0}
main>p:last-child:not(:first-of-type){font-weight:600}
form>label+button{margin-top:1rem}
@media(min-width:52rem){
main:has(>section:is([role=alert],[data-typehtml-error-summary])+form){max-width:62rem;display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);column-gap:2rem;align-items:start}
main>h1{grid-column:1/-1}
main:has(>section+form)>section:is([role=alert],[data-typehtml-error-summary]){position:sticky;top:1rem;max-height:75vh;overflow:auto}
main:has(>section+form)>p{grid-column:1/-1}
}
@media(max-width:38rem){main{margin:auto}}
@media(max-width:32rem){button{width:100%;margin-inline:0}main{padding:1.5rem 1.15rem}}
`;

export const formHead = `<meta name="viewport" content="width=device-width, initial-scale=1"><style>${formStyle}</style>`;

export const releaseStyle = `
.comparison{display:grid;grid-template-columns:1.16fr 1fr;gap:2rem;align-items:start;margin-top:2rem}
#matrix{border-collapse:separate;border-spacing:.3rem}
#matrix caption{margin:0 0 .8rem;display:table-caption}
#matrix th,#matrix td{border:0;padding:0;vertical-align:middle}
#matrix th{font-size:.87rem;font-weight:600;text-align:center}
#matrix th:first-child{width:23%;text-align:left}
#matrix thead{background:none}
#matrix thead th:not(:first-child){width:auto}
#matrix a{display:block;padding:1.35rem .9rem;border-radius:.5rem;text-decoration:none;font-size:.92rem;background:#def4eb;text-transform:capitalize}
#matrix a[data-state=block]{background:#ffe7e3}
#matrix a[data-state=unknown]{background:#fff1d3}
#matrix a:hover{box-shadow:inset 0 0 0 1px}
#matrix strong{display:block;font-size:1.1rem;color:#192338}
.pairs{min-width:0}
.pairs section{background:white;padding:1.5rem;border-top:3px solid #244bcd;margin:0}
.pairs h2{display:flex;gap:.5rem;flex-wrap:wrap;align-items:baseline}
.pairs strong[data-state]{font-size:1rem;text-transform:capitalize}
.pairs p{margin:.6rem 0}
.pairs p+p{border-top:1px solid #dbe2ee;padding-top:.8rem}
.pairs nav{justify-content:space-between;border-top:1px solid #dbe2ee;padding-top:.6rem}
.route{display:block;word-break:break-all;user-select:all;text-wrap:balance}
button{background:#244bcd;border:0;border-radius:.4rem;color:white;font:600 .9rem system-ui;padding:.8rem 1rem;margin-top:.7rem;cursor:pointer}
button:hover{background:#193793}
@media(min-width:54rem){main:has(#decision+button){display:grid;grid-template-columns:1fr auto;align-items:start}#decision+button{margin-left:1rem}main:has(#decision+button)>:nth-child(n+3){grid-column:1/-1}}
@media screen{
@supports selector(:has(*)){
.pairs section:not(.initial):not(:target),.pairs:has(:target) section:not(:target){display:none}
${[0,1,2,3].map(i => `.comparison:has(#pair-${i}:target) #matrix [href="#pair-${i}"],.comparison:not(:has(section:target)):has(#pair-${i}.initial) #matrix [href="#pair-${i}"]`).join(',')}{box-shadow:inset 0 0 0 2px #244bcd;background:white}
}}
@media(max-width:52rem){.comparison{grid-template-columns:1fr;gap:1rem}#matrix a{padding:1rem .35rem}#matrix strong,#matrix th{font-size:clamp(.75rem,3.6vw,1rem)}.pairs section{padding:1rem}}
@media print{.comparison{display:block}.pairs nav,button{display:none}}
`;

export const catalogStyle = `
.directory{display:grid;grid-template-columns:minmax(12rem,22%) minmax(0,1fr);gap:2rem;margin-top:2rem}
.directory nav{position:sticky;top:1rem;margin:0;display:block;align-self:start;max-height:calc(100vh - 2rem);overflow:auto;border-top:2px solid #244bcd}
.directory nav strong,.directory nav a{display:block;padding:.6rem .4rem;border-bottom:1px solid #d8dee9}
.directory nav a:hover,.directory nav a:focus-visible{background:#eaf0fa;outline-offset:-3px}
.directory section:first-child{margin-top:0}
.back{display:inline-block;margin-top:1.25rem;font-size:.9rem}
.limits{border-block:1px solid #d9e0eb;padding:.8rem 0;justify-content:space-between;gap:1rem}
.limits dd{font-weight:600}
@media(max-width:55rem),print{.directory{display:block}.directory nav{position:static;max-height:none;display:flex;gap:0 1rem;margin-bottom:1.6rem}}
@media(max-width:42rem){.limits{justify-content:stretch}.limits>div{display:flex;align-items:baseline;justify-content:space-between;gap:.5rem}}
@media print{.back,.directory nav{display:none}}
`;
