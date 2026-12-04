/** Re-export of the canonical identity module.
 *
 * The implementation lives in `scripts/fixtures/harness-runtime-identity.mjs`
 * because the runner copies that exact file into every fixture profile, and a
 * fixture that validated the lab identity with different rules than the runner
 * would let one side accept an identity the other rejects. This module exists
 * only so runner-side imports read naturally.
 */
export {
    IDENTITY_FIELDS,
    IDENTITY_FILE,
    UPSTREAM_IDENTITY,
    archivedTeamFile,
    describeIdentity,
    fixtureIdentity,
    isRenamedPackage,
    normalizePluginIdentity,
    packageDirectory,
    parseIdentity,
    patchEntry,
    pluginRoute,
    profilePackageDirectory,
    readIdentityFile,
    teamFile,
    yamlScalar,
} from './fixtures/harness-runtime-identity.mjs';
