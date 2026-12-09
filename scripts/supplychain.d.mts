/** `scripts/supplychain.mjs` için tip bildirimi (test ve CI betikleri kullanır). */
export declare function sha256File(file: string): string;
export declare function parseSums(text: string): { digest: string; file: string }[];
export declare function buildSums(dir: string, files?: string[]): string;
export declare function checkSbom(sbom: unknown): { errors: string[]; warns: string[] };
export declare function checkProvenance(prov: unknown, digestOf: (name: string) => string | null): { errors: string[]; warns: string[] };

export declare const SIG_FORMAT: string;
export declare const SIG_ALGORITHM: string;
export interface SignatureManifest {
  format: string;
  algorithm: string;
  keyKind: "durable" | "ephemeral" | string;
  identity: string;
  signedAt: string;
  publicKey: string;
  artifacts: { file: string; sha256: string; signature: string }[];
}
export declare function generateSigningKey(): { privateKey: string; publicKey: string };
export declare function signingMessage(file: string, digest: string): string;
export declare function signArtifact(privateKeyB64: string, file: string, digest: string): string;
export declare function verifyArtifact(publicKeyB64: string, file: string, digest: string, signatureB64: string): boolean;
export declare function buildSignatureManifest(p: {
  dir: string;
  files?: string[];
  privateKey: string;
  identity?: string;
  keyKind?: "durable" | "ephemeral";
  signedAt?: string;
}): SignatureManifest;
export declare function verifySignatureManifest(p: { dir: string; manifest: unknown; onDisk?: string[] }): {
  errors: string[];
  warns: string[];
  verified: number;
};
export declare function auditLockfile(p: { lock: unknown; pkg: unknown }): { errors: string[]; warns: string[] };
export declare function checkSbomCoverage(p: { sbom: unknown; pkg: unknown; lock?: unknown }): { errors: string[]; warns: string[] };
export declare const LICENSE_POLICY_FORMAT: string;
export interface LicensePolicy {
  format: string;
  allow: string[];
  review: string[];
  deny: string[];
}
export declare const DEFAULT_LICENSE_POLICY: {
  readonly format: string;
  readonly allow: readonly string[];
  readonly review: readonly string[];
  readonly deny: readonly string[];
};
export interface LicenseComponentResult {
  name: string;
  version: string;
  licenses: string[];
  verdict: "allow" | "review" | "unknown" | "missing" | "deny";
}
export declare function normalizeLicensePolicy(p?: unknown): LicensePolicy;
export declare function licenseIdsOf(component: unknown): string[];
export declare function evaluateLicenseExpression(expression: string, policy?: unknown): LicenseComponentResult["verdict"];
export declare function checkLicensePolicy(
  sbom: unknown,
  opts?: { policy?: unknown; strict?: boolean },
): { errors: string[]; warns: string[]; counts: Record<string, number>; components: LicenseComponentResult[] };
