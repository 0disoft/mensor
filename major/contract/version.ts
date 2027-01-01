import pkg from "./package.json" with {type:"json"};

// The v4 wire producer is part of buildId. It changes only with the manifest format.
export const releaseInfo=Object.freeze({
  compiler:pkg.version,
  typehtml:pkg.dependencies["@0disoft/typehtml"],
  policy:"mensor-3.9.0",
  codec:"typehtml-transport/4",
  producer:"3.0.0"
});

// Includes historical candidate markers as well as published compilers.
const history=new Map<string,string[]>([
  ["mensor-3.0.0",["3.0.0"]],
  ["mensor-3.1.0",["3.1.0"]],
  ["mensor-3.2.0",["3.2.0"]],
  ["mensor-3.3.0",["3.3.0"]],
  ["mensor-3.4.0",["3.4.0"]],
  ["mensor-3.5.0",["3.5.0"]],
  ["mensor-3.6.0",["3.6.0"]],
  ["mensor-3.7.0",["3.7.0"]],
  ["mensor-3.8.0",["3.8.0"]],
  ["mensor-3.9.0",["3.9.0","3.10.0","3.11.0","3.12.0","3.13.0","3.14.0","3.15.0","3.16.0",
    "3.17.0","3.18.0","3.19.0","3.20.0","3.21.0","3.22.0","3.23.0","3.24.0","3.25.0","3.26.0","3.27.0","3.28.0","3.29.0"]]
]);
const current=history.get(releaseInfo.policy)??[];
history.set(releaseInfo.policy,[...new Set([...current,releaseInfo.compiler])]);

export const compilerPolicies=Array.from(history,([policy,compilers])=>({policy,compilers}));
export const readableCompilers=compilerPolicies.flatMap(group=>group.compilers);
export const readablePolicies=[...history.keys()];
