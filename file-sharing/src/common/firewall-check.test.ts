import { suite, test, expect } from "vitest";
import { evaluateFirewalldState, evaluateUfwState } from "./firewall-rules";

suite("firewalld state evaluation", () => {
  const sambaOpts = {
    firewalldServices: ["samba"],
    ports: [{ port: 445, protocol: "tcp" as const }],
  };

  test("open when the samba service is allowed", () => {
    expect(evaluateFirewalldState(["ssh", "samba", "cockpit"], [], sambaOpts)).toBe("open");
  });

  test("open when the required ports are allowed", () => {
    expect(evaluateFirewalldState(["ssh"], ["445/tcp", "139/tcp"], sambaOpts)).toBe("open");
  });

  test("blocked when neither service nor ports are allowed", () => {
    expect(evaluateFirewalldState(["ssh", "cockpit"], ["8080/tcp"], sambaOpts)).toBe("blocked");
  });

  test("blocked when only some required ports are allowed", () => {
    const opts = {
      firewalldServices: ["nfs"],
      ports: [
        { port: 2049, protocol: "tcp" as const },
        { port: 111, protocol: "tcp" as const },
      ],
    };
    expect(evaluateFirewalldState([], ["2049/tcp"], opts)).toBe("blocked");
  });
});

suite("ufw state evaluation", () => {
  const sambaOpts = {
    ufwAppProfiles: ["Samba"],
    ports: [{ port: 445, protocol: "tcp" as const }],
  };

  test("inactive when ufw is not active", () => {
    expect(evaluateUfwState("Status: inactive\n", sambaOpts)).toBe("inactive");
    expect(evaluateUfwState("", sambaOpts)).toBe("inactive");
  });

  test("blocked when active with no matching rules", () => {
    const status = [
      "Status: active",
      "",
      "To                         Action      From",
      "--                         ------      ----",
      "22/tcp                     ALLOW       Anywhere",
      "22/tcp (v6)                ALLOW       Anywhere (v6)",
    ].join("\n");
    expect(evaluateUfwState(status, sambaOpts)).toBe("blocked");
  });

  test("open when a port/protocol rule matches", () => {
    const status = [
      "Status: active",
      "",
      "To                         Action      From",
      "--                         ------      ----",
      "445/tcp                    ALLOW       Anywhere",
    ].join("\n");
    expect(evaluateUfwState(status, sambaOpts)).toBe("open");
  });

  test("open when a bare port rule matches (ufw allow 445)", () => {
    const status = ["Status: active", "", "445                        ALLOW       Anywhere"].join(
      "\n"
    );
    expect(evaluateUfwState(status, sambaOpts)).toBe("open");
  });

  test("open when an app profile rule matches", () => {
    const status = [
      "Status: active",
      "",
      "Samba                      ALLOW       Anywhere",
      "Samba (v6)                 ALLOW       Anywhere (v6)",
    ].join("\n");
    expect(evaluateUfwState(status, sambaOpts)).toBe("open");
  });

  test("LIMIT rules count as allowed", () => {
    const status = ["Status: active", "", "445/tcp                    LIMIT       Anywhere"].join(
      "\n"
    );
    expect(evaluateUfwState(status, sambaOpts)).toBe("open");
  });

  test("DENY rules do not count as allowed", () => {
    const status = ["Status: active", "", "445/tcp                    DENY        Anywhere"].join(
      "\n"
    );
    expect(evaluateUfwState(status, sambaOpts)).toBe("blocked");
  });
});
