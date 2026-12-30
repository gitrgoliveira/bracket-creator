// Recipe registry.
//
// Each group of captures lives in its own file and exports { families, recipes }
// so the files stay independently editable. A recipe is mostly declarative -
// where to look, how big, what to wait for - with a drive() for the captures
// whose subject IS a procedure (opening an editor, scoring a bout). Pure data
// does not survive those, and forcing it to would grow a step DSL for no gain.
//
// Families exist because several captures share one seeded tournament; the
// runner seeds each family once per run.
import * as admin from './admin.mjs';
import * as adminsetup from './adminsetup.mjs';
import * as webui from './webui.mjs';
import * as publicViews from './public.mjs';
import * as videos from './videos.mjs';
import * as editors from './editors.mjs';
import * as scored from './scored.mjs';
import * as knockout from './knockout.mjs';
import * as hero from './hero.mjs';
import * as branding from './branding.mjs';
import * as publicNames from './public_names.mjs';
import * as drawVisibility from './draw_visibility.mjs';
import * as posters from './posters.mjs';
import * as launch from './launch.mjs';
import * as qrAddress from './qr_address.mjs';
import * as update from './update.mjs';
import * as late from './late.mjs';

// Each module paired with its file name, because a module cannot name its own
// file and the SINCE scoping (lib/scope.mjs) needs to know which recipe files
// a family lives in - the one that declares it AND every one holding its
// recipes, since `demo` is declared in admin.mjs and captured from public.mjs.
const groups = [
  [admin, 'admin.mjs'],
  [adminsetup, 'adminsetup.mjs'],
  [webui, 'webui.mjs'],
  [publicViews, 'public.mjs'],
  [videos, 'videos.mjs'],
  [editors, 'editors.mjs'],
  [scored, 'scored.mjs'],
  [knockout, 'knockout.mjs'],
  [hero, 'hero.mjs'],
  [branding, 'branding.mjs'],
  [publicNames, 'public_names.mjs'],
  [drawVisibility, 'draw_visibility.mjs'],
  [posters, 'posters.mjs'],
  [launch, 'launch.mjs'],
  [qrAddress, 'qr_address.mjs'],
  [update, 'update.mjs'],
  [late, 'late.mjs'],
];

// family -> Set of repo-relative recipe file paths that touch it. A family may
// also list `assets`: files of recipes/ that its captures read at run time
// beyond the files that declare it and hold its recipes (the hero stage page,
// hero-stage.html, and for the clip filmed on it, hero.mjs, which opens it).
// An asset counts as a recipe file of that family, so a change to it re-runs
// the family on a scoped run; lib/scope.mjs keeps everything under recipes/
// out of the every-family harness set, so nothing else would claim it. It is
// the one way a family claims a file of recipes/: `sources` names application
// source.
export const recipeFiles = new Map();
const touches = (family, file) => {
  if (!recipeFiles.has(family)) recipeFiles.set(family, new Set());
  recipeFiles.get(family).add(`scripts/screenshots/recipes/${file}`);
};

// Merge by hand rather than with Object.assign: two files declaring the same
// family key would otherwise silently override one another, and the loser's
// recipes would quietly seed against the winner's fixture.
export const families = {};
for (const [group, file] of groups) {
  for (const r of group.recipes || []) touches(r.family, file);
  for (const [key, family] of Object.entries(group.families || {})) {
    touches(key, file);
    for (const asset of family.assets || []) touches(key, asset);
    // Re-exporting another file's family is how two groups share one seeded
    // tournament, so the same object under the same key is fine. Two DIFFERENT
    // families under one key is the bug: the loser's recipes would silently
    // capture against the winner's fixture.
    if (families[key] && families[key] !== family) {
      throw new Error(`two different fixture families are both called "${key}" - ` +
        'rename one; family keys are global across recipe files');
    }
    families[key] = family;
  }
}
export const recipes = groups.flatMap(([g]) => g.recipes || []);
