// The runtime entry has no dependencies. pnpm 11 otherwise carries GDP's optional
// tooling peers into --prod installs. Root direct dev dependencies provide lint/tsc.
export const hooks = {
  readPackage(pkg) {
    if (pkg.name === '@gdp-ts/core' && pkg.version === '0.1.0') {
      for (const tool of ['eslint', 'typescript', 'oxlint']) {
        delete pkg.peerDependencies?.[tool];
        delete pkg.peerDependenciesMeta?.[tool];
      }
    }
    return pkg;
  },
};
