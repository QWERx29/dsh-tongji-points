/**
 * Run every test file in one process.
 *
 * `node --test` spawns a child per file, which some sandboxes refuse
 * (`spawn EPERM`); importing the files runs the same tests in-process.
 */
import './iam.test.mjs'
import './tongji.test.mjs'
import './pricing.test.mjs'
import './plugin.test.mjs'
