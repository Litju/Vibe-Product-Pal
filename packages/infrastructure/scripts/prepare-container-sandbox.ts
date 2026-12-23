#!/usr/bin/env node
// Explicit, one-time preparation of the container sandbox image. It is the only
// step that pulls the pinned base image or builds the runtime image; the sandbox
// itself never pulls. Run with the Docker engine started:
//   node packages/infrastructure/scripts/prepare-container-sandbox.ts
import {
  ContainerExecutionSandboxPort,
  DockerCliRuntime,
} from '../src/container-execution-sandbox.ts';

const tag = await ContainerExecutionSandboxPort.prepareImage(new DockerCliRuntime());
process.stdout.write(`Prepared sandbox runtime image ${tag}\n`);
