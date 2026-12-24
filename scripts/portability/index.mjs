import {localPortability} from '@runeditrun/rer/portability';
import {refuse} from '@runeditrun/rer/errors';
import {transient} from './policy.mjs';
import {refuseOlderThanErasure} from './keep-erased.mjs';

export function chestPortability() {
 const storage={database:'foundation',buckets:{originals:'BLOBS'},transient};
 const local=localPortability({...storage,policyModule:'scripts/portability/policy.mjs'});
 const exporter=localPortability({...storage,policyModule:'scripts/portability/export-policy.mjs'});
 return {...local,remote:true,
  async export(context) {
   if(context.target!=='remote'){
    if(context.origin)throw refuse('Export with --origin requires explicit --target remote. No archive was written.');
    return exporter.export(context);
   }
   return (await import('./remote.mjs')).transferRemote(context,'export');
  },
  async import(context) {
   if(context.target!=='remote'){await refuseOlderThanErasure(context);return local.import(context);}
   return (await import('./remote.mjs')).transferRemote(context,'import');
  },
 };
}
