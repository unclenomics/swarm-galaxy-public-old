import { readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
// Compile disposable native probes on Windows and Debian WSL, never invoking a live installer.
export function fixtures(root) {
  const dir = join(root, "package");
  mkdirSync(join(dir, "resources"), { recursive: true });
  const linux = execFileSync(
    "wsl.exe",
    ["-d", "Debian", "--", "wslpath", "-a", dir.replaceAll("\\", "/")],
    { encoding: "utf8" },
  ).trim();
  for (const v of [1, 2]) {
    writeFileSync(
      join(dir, "probe.cs"),
      "class Pilot { static void Main() { System.Console.WriteLine(" + v + "); } }",
    );
    execFileSync(
      join(process.env.WINDIR, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
      ["/nologo", "/out:Swarm Galaxy.exe", "probe.cs"],
      { cwd: dir },
    );
    writeFileSync(join(dir, "resources", "server.asar"), "synthetic server " + v);
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "Compress-Archive -LiteralPath 'Swarm Galaxy.exe','resources' -DestinationPath " +
          v +
          ".zip",
      ],
      { cwd: dir },
    );
    execFileSync(
      "wsl.exe",
      ["-d", "Debian", "--", "gcc", "-x", "c", "-", "-o", linux + "/" + v + ".elf"],
      { input: "int main(void){return " + v + "-1;}\n" },
    );
  }
  return ["1.zip", "2.zip", "1.elf", "2.elf"].map((name) => readFileSync(join(dir, name)));
}
