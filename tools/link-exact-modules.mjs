// Exact host modules ship with the pinned checkout, not npm. Keep worktree-specific absolute
// paths out of the lockfile. Standalone Bun unit tests don't require an Exact checkout.
import {existsSync, lstatSync, mkdirSync, symlinkSync, realpathSync, unlinkSync} from 'node:fs'
import {resolve} from 'node:path'
const source = resolve(process.env.EXACT2 || '../exact', 'packages/clipboard')
if (existsSync(source)) {
  const target = 'node_modules/@exact/clipboard'
  mkdirSync('node_modules/@exact', {recursive: true})
  if (lstatSync(target, {throwIfNoEntry: false})?.isSymbolicLink() &&
      (!existsSync(target) || realpathSync(target) !== realpathSync(source))) unlinkSync(target)
  if (!existsSync(target)) symlinkSync(source, target, 'dir')
}
