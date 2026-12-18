#!/usr/bin/env bun
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const cliEntry = resolve(dirname(createRequire(import.meta.url).resolve("@openrin/cli")), "cli.js");
await import(pathToFileURL(cliEntry).href);
