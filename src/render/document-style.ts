// Standalone pages only. Embeddable controls inherit the host's styles.
const base = `
*{box-sizing:border-box}
body{margin:0;color:#17332f;background:#fffefa;font:16px/1.52 system-ui,sans-serif;overflow-wrap:anywhere}
h1,h2,h3,p,pre,dl,dd{margin:0}
h1,h2,h3{line-height:1.18;letter-spacing:-.035em}
h1{font-family:Georgia,serif;font-weight:400;text-wrap:balance;font-size:clamp(1.9rem,4vw,3rem)}
h2{font-size:1.45rem}
a{color:#125749;text-underline-offset:.2em}
:focus-visible{outline:3px solid #167864;outline-offset:4px}
code,pre{font:.91em/1.55 Consolas,monospace;white-space:pre-wrap}
@media print{body{background:white}tr,h2,h3{break-inside:avoid}h2,h3{break-after:avoid}}
`;

export const reportStyle = base + `
body{max-width:74rem;padding:0 clamp(1rem,5vw,4rem) 4rem;margin:auto}
header{display:flex;justify-content:space-between;align-items:center;gap:1rem;padding:1.25rem 0;border-bottom:2px solid #36554d;margin-bottom:2rem;color:#53655f;font-size:.875rem}
header strong{font-size:1.15rem;letter-spacing:-.04em;color:#125749}
h1{margin-bottom:.75rem}
main>h2,h3,caption{font-size:1.1rem;font-weight:650;text-align:left;margin:1.6rem 0 .65rem}
p,footer{color:#485e56;max-width:80ch}
footer{margin-top:2rem;padding-top:1rem;border-top:1px solid #c7d1ca;font-size:.92rem}
section+section{padding-top:2rem;border-top:2px solid #36554d}
section{margin-top:2rem;scroll-margin:1rem}
nav{display:flex;flex-wrap:wrap;gap:.5rem 1.4rem;margin-top:1rem}
nav a{padding:.3rem 0}
section:target h2{color:#125749}
.route{margin:.45rem 0 1rem;color:#125749;font-weight:600}
dl{display:flex;gap:1rem 2rem;flex-wrap:wrap}
dt,thead{font-size:.81rem;color:#40574f;font-weight:600}
dd{font-size:.98rem;font-variant-numeric:tabular-nums}
.limits{border-block:1px solid #d6dcd6;padding:.8rem 0;justify-content:space-between}
.limits dd{font-weight:600}
.summary{margin-top:1rem;font-weight:600}
td strong[data-state]::first-letter{text-transform:uppercase}
table{border-collapse:collapse;table-layout:fixed;width:100%;text-align:left}
thead{background:#eaf0ea}
th,td{padding:.7rem .85rem;vertical-align:top;border-bottom:1px solid #d6dcd6}
th:first-child{width:21%}th:nth-child(2){width:26%}
tbody{font-size:.94rem}
tbody tr:hover{background:#f3f6ef}
th code{color:#125749;font-weight:700}
section>pre{border-left:3px solid #94a69f;padding-left:1rem}
[data-state=pass]{color:#076348}
[data-state=block]{color:#ad2c20}
[data-state=unknown]{color:#884800}
h1[data-state]:first-letter{text-transform:uppercase}
td strong[data-state]{display:block;margin-bottom:.25rem}
td p+p{margin-top:.8rem}
@media(max-width:42rem){
header{margin-bottom:1.4rem}
dl{display:grid;gap:.6rem}
.limits{justify-content:stretch}
.limits>div{display:flex;align-items:baseline;justify-content:space-between;gap:.5rem}
table,tbody,thead{display:block}
caption{display:block}
th,td{padding:.55rem 0;border:0}
tr{display:grid;grid-template-columns:46% 54%;border-bottom:1px solid #c7d1ca}
th:first-child,th:nth-child(2){width:auto}
tr>*{padding-inline:.4rem}
tr>:last-child{grid-column:1/-1;padding-top:0}
thead tr>:last-child{font-weight:500}
}
`;

export const formHead = `<meta name="viewport" content="width=device-width, initial-scale=1"><style>${base}
main{border-top:5px solid #125749;max-width:38rem;margin:auto;padding:clamp(2rem,8vw,5rem) 1.35rem}
h1{font-size:clamp(1.8rem,5vw,2.4rem);margin-bottom:1.75rem}
h2{font-size:1.1rem}
section[role=alert],section[data-typehtml-error-summary]{padding:.9rem 1rem;border-left:4px solid #b72c1e;background:#fff0eb;color:#912419;margin-bottom:1.5rem}
ul{margin:.5rem 0 0;padding-left:1.25rem}
section a{color:inherit}
p,fieldset{margin:0 0 1.35rem}
fieldset{min-width:0;border:0;padding:0}
label,legend{display:block;font-weight:600;padding:0;margin-bottom:.4rem}
fieldset label{font-weight:400}
input,textarea,select,button{font:inherit;max-width:100%;accent-color:#125749}
input:not([type=checkbox],[type=radio],[type=hidden]),textarea,select{display:block;width:100%;border:1px solid #82988f;background:white;color:inherit;border-radius:.4rem;padding:.65rem .8rem}
input:is([type=checkbox],[type=radio]){width:1.2rem;height:1.2rem;vertical-align:middle;margin:0 .35rem 0 0}
[aria-describedby$="-error"]{box-shadow:0 0 0 2px #b72c1e}
span{display:block;margin-top:.35rem;font-size:.92rem;color:#53655f}
span[id$="-error"],ul[id$="-error"]{color:#aa281b}
button{border:0;border-radius:.45rem;background:#125749;color:white;font-weight:600;padding:.75rem 1.45rem;cursor:pointer;margin:.25rem .6rem .25rem 0}
button+button{background:#eaf0ea;color:#17332f}
button:hover{filter:brightness(.91)}
@media(max-width:32rem){button{width:100%;margin-inline:0}main{padding:1.5rem 1.15rem}}
</style>`;
