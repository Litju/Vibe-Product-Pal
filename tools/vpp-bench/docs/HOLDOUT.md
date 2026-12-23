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
