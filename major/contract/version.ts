import pkg from "./package.json" with {type:"json"};

// The v4 wire producer is part of buildId. It changes only with the manifest format.
export const releaseInfo=Object.freeze({
  compiler:pkg.version,
  typehtml:pkg.dependencies["@0disoft/typehtml"],
  policy:"mensor-3.9.0",
  codec:"typehtml-transport/4",
  producer:"3.0.0"
});

const historical=["3.0.0","3.1.0","3.2.0","3.3.0","3.4.0","3.5.0","3.6.0","3.7.0","3.8.0","3.9.0"];
export const currentPolicyCompilers=["3.10.0","3.11.0","3.12.0","3.13.0","3.14.0","3.15.0","3.16.0","3.17.0","3.18.0",releaseInfo.compiler];
export const readableCompilers=[...historical,...currentPolicyCompilers];
export const readablePolicies=[...new Set([...historical.map(v=>"mensor-"+v),releaseInfo.policy])];
