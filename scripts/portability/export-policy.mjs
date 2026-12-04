import {policy} from './policy.mjs';
import {preserveLegacyRoster} from './legacy-roster.mjs';

export default policy;
export async function createPolicy({db}) {
 await preserveLegacyRoster(db);
 return policy;
}
