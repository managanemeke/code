import { dirname, extname, join, resolve } from "node:path";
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
      if (entry.isFile && /^cover(?:\.[^.]+)?$/i.test(entry.name)) {
        covers.push(join(dir, entry.name));
      }
    }
  }
  return covers.sort();
}

async function resizeCover(file: string, useMagick: boolean) {
  const path = resolve(file);
  const extension = extname(path);
  const destination = extension.toLowerCase() === ".jpg"
    ? path
    : path.slice(0, path.length - extension.length) + ".jpg";
  if (destination !== path) {
    try {
      await Deno.lstat(destination);
      console.log(`${file} — уже существует ${destination}`);
      return;
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    }
  }

  const frame = `${path}[0]`;
  const inspect = ["-ping", "-format", "%m %w %h %Q", frame];
  const metadata = useMagick
    ? await run("magick", ["identify", ...inspect])
    : await run("identify", inspect);
  const [format, ...values] = metadata.split(/\s+/);

  const [width, height, currentQuality] = values.map(Number);
  const limit = width === height ? 1080 : 1920;
  const keepJpeg = format === "JPEG" && Math.max(width, height) <= limit &&
    currentQuality <= quality;
  if (keepJpeg && destination === path) {
    console.log(`${file} — уже в пределах заданных размеров и качества`);
    return;
  }

  const before = await Deno.stat(path);
  const tmp = await Deno.makeTempFile({ dir: dirname(path) });
  let replaced = false;
  try {
    if (keepJpeg) {
      await Deno.copyFile(path, tmp);
    } else {
      await run(useMagick ? "magick" : "convert", [
        frame,
        "-auto-orient",
        "-resize",
        `${limit}x${limit}>`,
        "-colorspace",
        "sRGB",
        "-background",
        "white",
        "-alpha",
        "remove",
        "-alpha",
        "off",
        "-strip",
        "-sampling-factor",
        "4:2:0",
        "-interlace",
        "Plane",
        "-quality",
        String(quality),
        `jpeg:${tmp}`,
      ]);
    }
    const after = await Deno.stat(tmp);
    if (
      format === "JPEG" && destination === path && after.size >= before.size
    ) {
      console.log(`${file} — сжатие не уменьшило вес, сохранён исходник`);
      return;
    }
    if (before.mode !== null) await Deno.chmod(tmp, before.mode & 0o7777);
    if (destination === path) {
      await Deno.rename(tmp, path);
      replaced = true;
    } else {
      // Publish the complete JPEG only if its name is still available.
      await Deno.link(tmp, destination);
    }
    console.log(`${destination} — ${before.size} → ${after.size} байт`);
  } finally {
    if (!replaced) await Deno.remove(tmp);
  }
}

const covers = Deno.args.length ? Deno.args : await findCovers();
if (covers.length) {
  const useMagick = await hasMagick();
  for (const file of covers) {
    try {
      await resizeCover(file, useMagick);
    } catch (error) {
      console.error(
        `${file} — ${error instanceof Error ? error.message : error}`,
      );
      Deno.exitCode = 1;
    }
  }
}
