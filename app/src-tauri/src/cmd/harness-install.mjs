import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { dirname, delimiter, join, resolve } from "node:path";

const root = process.cwd();
const version = process.argv[2];
if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) throw new Error("Invalid Harness version");
const bin = dirname(process.execPath);
const npm = join(process.platform === "win32" ? bin : resolve(bin, "../lib"), "node_modules/npm/bin/npm-cli.js");
const releases = join(root, "releases");
const target = join(releases, version);
const cli = "node_modules/@deepseek-ai/dsh/lib/bin.js";
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !/^(npm_|node_options$|node_path$|dsh_|flux_dsh_|deepseek_|path$)/i.test(key),
  ),
);
env.PATH = bin + delimiter + (process.env.PATH || "");
env.NPM_CONFIG_CACHE = join(root, "cache");
env.NPM_CONFIG_USERCONFIG = join(root, "user.npmrc");
env.NPM_CONFIG_GLOBALCONFIG = join(root, "global.npmrc");
env.NPM_CONFIG_UPDATE_NOTIFIER = "false";

function run(args, cwd, timeout) {
  return new Promise((accept, reject) => {
    const child = spawn(process.execPath, args, {
      cwd,
      windowsHide: true,
      env,
      timeout,
      stdio: ["ignore", "ignore", "inherit"],
    });
    child.once("error", reject);
    child.once("exit", (code) => (code === 0 ? accept() : reject(new Error("Harness installation failed"))));
  });
}

await mkdir(releases, { recursive: true });
if (!existsSync(join(target, cli))) {
  const staging = await mkdtemp(join(releases, ".install-"));
  try {
    await writeFile(join(staging, "package.json"), JSON.stringify({ private: true }));
    await run(
      [
        npm,
        "install",
        "--prefix",
        staging,
        "--registry=https://registry.npmjs.org/",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--no-save",
        "--no-package-lock",
        "--fetch-retries=2",
        "--fetch-timeout=60000",
        "--loglevel=error",
        "@deepseek-ai/dsh@" + version,
      ],
      staging,
      900000,
    );
    env.DSH_HOME = join(staging, ".probe");
    await run([join(staging, cli), "--version"], staging, 90000);
    await rm(env.DSH_HOME, { force: true, recursive: true });
    await rename(staging, target);
  } finally {
    await rm(staging, { force: true, recursive: true, maxRetries: 4 });
  }
}
