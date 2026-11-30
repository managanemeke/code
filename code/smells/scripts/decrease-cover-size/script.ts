import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const quality = 82;
const decoder = new TextDecoder();

async function run(command: string, args: string[]): Promise<string> {
  const result = await new Deno.Command(command, { args }).output();
  if (!result.success) {
    throw new Error(
      decoder.decode(result.stderr).trim() || `${command}: код ${result.code}`,
    );
  }
  return decoder.decode(result.stdout).trim();
}

async function hasMagick(): Promise<boolean> {
  try {
    await run("magick", ["-version"]);
    return true;
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return false;
    throw error;
  }
}

async function findCovers(): Promise<string[]> {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const covers: string[] = [];
  for await (const article of Deno.readDir(root)) {
    if (!article.isDirectory || !/^\d{3}-/.test(article.name)) continue;
    const dir = join(root, article.name);
    for await (const entry of Deno.readDir(dir)) {
      if (entry.isFile && /^cover\.jpe?g$/.test(entry.name)) {
        covers.push(join(dir, entry.name));
      }
    }
  }
  return covers.sort();
}

async function resizeCover(file: string, useMagick: boolean) {
  const path = resolve(file);
  const inspect = ["-ping", "-format", "%m %w %h %Q", path];
  const metadata = useMagick
    ? await run("magick", ["identify", ...inspect])
    : await run("identify", inspect);
  const [format, ...values] = metadata.split(/\s+/);
  if (format !== "JPEG") throw new Error(`Ожидался JPEG: ${file}`);
  const [width, height, currentQuality] = values.map(Number);
  const limit = width === height ? 1080 : 1920;
  if (Math.max(width, height) <= limit && currentQuality <= quality) {
    console.log(`${file} — уже в пределах заданных размеров и качества`);
    return;
  }

  const before = await Deno.stat(path);
  const tmp = await Deno.makeTempFile({ dir: dirname(path) });
  let replaced = false;
  try {
    await run(useMagick ? "magick" : "convert", [
      path,
      "-auto-orient",
      "-resize",
      `${limit}x${limit}>`,
      "-strip",
      "-sampling-factor",
      "4:2:0",
      "-interlace",
      "Plane",
      "-quality",
      String(quality),
      `jpeg:${tmp}`,
    ]);
    const after = await Deno.stat(tmp);
    if (after.size >= before.size) {
      console.log(`${file} — сжатие не уменьшило вес, сохранён исходник`);
      return;
    }
    if (before.mode !== null) await Deno.chmod(tmp, before.mode & 0o7777);
    await Deno.rename(tmp, path);
    replaced = true;
    console.log(`${file} — ${before.size} → ${after.size} байт`);
  } finally {
    if (!replaced) await Deno.remove(tmp);
  }
}

const covers = Deno.args.length ? Deno.args : await findCovers();
if (covers.length) {
  const useMagick = await hasMagick();
  for (const file of covers) await resizeCover(file, useMagick);
}
