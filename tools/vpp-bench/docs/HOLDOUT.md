# The protected tasks

Two tasks in each suite, 12 in all, are not in this repository. `registry/holdout.json` has their
opaque ids and one hash.

## How it works

- They are in a folder outside the repository. `VPPBENCH_HOLDOUT_DIR` says where.
- That folder has a manifest with the SHA-256 of every file and a random value. The public hash is the
  hash of the manifest. It binds the pack without helping anybody to guess what is in it.
- Without the variable, every command says that the tasks are absent and counts them as not run.
- When a file differs from the manifest, or the manifest from the public hash, the pack is refused.
- With the pack present, `qualify` searches this folder and every commit of the branch for its names
  and sentences.
- `qualify` runs the controls of the protected tasks too, and writes the result beside the pack.

`bench seal <folder>` makes a new manifest and a new public hash. It refuses a folder inside the
repository.

## The judge of plans has changed since the pack was sealed

The pack has to be validated again by whoever keeps it, before any result on it counts:

- A fact can now carry the forms the judge accepts (`right`, `about`, `fine`, `words`), and wordings for
  controls (`accept`, `refuse`). All of these are optional, and a pack without them still loads.
- Without them the judge only looks for the words in `need`, as before. On the public tasks, with
  their forms taken away, that let through about a quarter of the wrong wordings and refused about a
  quarter of the right ones. So the protected Idea tasks need forms, written by somebody who may see them.
- Every plan is now also checked for numbers and names nobody said, for one line `Status:`, and for
  taking back what it says. The briefs changed with that, so the fingerprints did too.
- QA tasks can carry corrections that are not quite right (`halfFixes`). In the public tasks two "right"
  versions broke a rule of their own; the protected ones should be looked at for the same.
- Then run `qualify` with the pack present and seal it again.

## What this is worth today

**The custody is weak, and no result on these tasks may be called blind.**

- The tasks were visible to the agents that wrote them. The same kind of agent works on the product.
- They sit on one computer, unencrypted, beside the product's source.
- The earlier version of them was in an unpublished branch on that computer, and still is.
- They were made in the same way as the public ones, so somebody who studied those knows their shape.

A blind evaluation needs new tasks, written by somebody who does not work on the product, kept
somewhere the product's developers cannot read, and run by a third person.

## Where they are now

The owner has the location. It is a local folder that was never published or uploaded.
