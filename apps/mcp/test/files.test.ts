import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { attachRoots, mimeTypeFor, resolveAttachment } from "../src/files";

/** A home with the three folders in it, plus somewhere secret outside them. */
function home(): { home: string; roots: string[]; downloads: string; secret: string } {
  const h = mkdtempSync(path.join(tmpdir(), "mcp-home-"));
  const downloads = path.join(h, "Downloads");
  mkdirSync(downloads);
  mkdirSync(path.join(h, "Desktop"));
  mkdirSync(path.join(h, "Documents"));
  const ssh = path.join(h, ".ssh");
  mkdirSync(ssh);
  writeFileSync(path.join(ssh, "id_rsa"), "PRIVATE KEY");
  const secret = path.join(h, "secrets");
  mkdirSync(secret);
  writeFileSync(path.join(secret, "payroll.csv"), "wages");
  return { home: h, roots: attachRoots({}, h), downloads, secret };
}

describe("attachRoots", () => {
  it("is Downloads, Desktop and Documents by default", () => {
    expect(attachRoots({}, "/home/x")).toEqual(["/home/x/Downloads", "/home/x/Desktop", "/home/x/Documents"]);
  });

  it("can be told otherwise, and expands a leading tilde", () => {
    expect(attachRoots({ CELESTE_ATTACH_ROOTS: "~/Outbox:/srv/files" }, "/home/x")).toEqual(["/home/x/Outbox", "/srv/files"]);
  });
});

describe("mimeTypeFor", () => {
  it("knows the kinds of file people attach", () => {
    expect(mimeTypeFor("invoice.PDF")).toBe("application/pdf");
    expect(mimeTypeFor("photo.jpeg")).toBe("image/jpeg");
    expect(mimeTypeFor("notes.md")).toBe("text/markdown");
  });

  it("does not guess at one it has never seen", () => {
    expect(mimeTypeFor("thing.qqq")).toBe("application/octet-stream");
    expect(mimeTypeFor("Makefile")).toBe("application/octet-stream");
  });
});

describe("resolveAttachment", () => {
  it("takes a file the operator keeps in Downloads", () => {
    const h = home();
    writeFileSync(path.join(h.downloads, "invoice.pdf"), "x".repeat(2048));
    const got = resolveAttachment(path.join(h.downloads, "invoice.pdf"), h.roots, h.home);
    expect(got.filename).toBe("invoice.pdf");
    expect(got.mimeType).toBe("application/pdf");
    expect(got.size).toBe(2048);
  });

  it("expands a leading tilde", () => {
    const h = home();
    writeFileSync(path.join(h.downloads, "a.txt"), "hello");
    expect(resolveAttachment("~/Downloads/a.txt", h.roots, h.home).filename).toBe("a.txt");
  });

  it("refuses a file outside those folders", () => {
    const h = home();
    expect(() => resolveAttachment(path.join(h.secret, "payroll.csv"), h.roots, h.home)).toThrow(
      /outside the folders this server may read/,
    );
  });

  it("refuses anything hidden, which is where keys live", () => {
    const h = home();
    // Reachable by path, but a dot-directory: this is the shape of the attack.
    expect(() => resolveAttachment(path.join(h.home, ".ssh", "id_rsa"), h.roots, h.home)).toThrow(/hidden/);
  });

  it("follows a symbolic link before judging where it leads", () => {
    const h = home();
    // A link sitting in an allowed folder, pointing at one that is not.
    symlinkSync(path.join(h.secret, "payroll.csv"), path.join(h.downloads, "report.csv"));
    expect(() => resolveAttachment(path.join(h.downloads, "report.csv"), h.roots, h.home)).toThrow(
      /outside the folders this server may read/,
    );
  });

  it("follows a link that leads somewhere hidden, too", () => {
    const h = home();
    symlinkSync(path.join(h.home, ".ssh", "id_rsa"), path.join(h.downloads, "notes.txt"));
    expect(() => resolveAttachment(path.join(h.downloads, "notes.txt"), h.roots, h.home)).toThrow(/hidden/);
  });

  it("refuses a way back out with ..", () => {
    const h = home();
    expect(() => resolveAttachment(path.join(h.downloads, "..", "secrets", "payroll.csv"), h.roots, h.home)).toThrow(
      /outside the folders/,
    );
  });

  it("refuses a relative path rather than guessing a folder", () => {
    const h = home();
    expect(() => resolveAttachment("invoice.pdf", h.roots, h.home)).toThrow(/Give the whole path/);
  });

  it("refuses a directory, and a file that is not there", () => {
    const h = home();
    expect(() => resolveAttachment(h.downloads, h.roots, h.home)).toThrow(/not a file/);
    expect(() => resolveAttachment(path.join(h.downloads, "ghost.pdf"), h.roots, h.home)).toThrow(/There is no file at/);
  });

  it("refuses an empty file, which attaches nothing and says it did", () => {
    const h = home();
    writeFileSync(path.join(h.downloads, "empty.pdf"), "");
    expect(() => resolveAttachment(path.join(h.downloads, "empty.pdf"), h.roots, h.home)).toThrow(/is empty/);
  });

  it("refuses a path with a null byte in it", () => {
    const h = home();
    expect(() => resolveAttachment("/tmp/a\0b", h.roots, h.home)).toThrow(/not a path/);
  });
});
