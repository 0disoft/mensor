// A package version change alone never expands the verified producer set.
export const rules = "mensor-static-2.0.0";
export const approvedProducers = Object.freeze([
  "2.0.0", "2.1.0", "2.2.0", "2.3.0", "2.4.0", "2.5.0", "2.6.0", "2.7.0", "2.8.0", "2.9.0", "2.10.0", "2.11.0", "2.12.0", "2.13.0", "2.14.0",
]);
export const comparisonVersion = "2.0.0";

export function requireProducer(version: string, policy: string = rules): void {
  if (policy !== rules || !approvedProducers.includes(version)) {
    throw new Error("Unsupported static rules or producer version.");
  }
}
