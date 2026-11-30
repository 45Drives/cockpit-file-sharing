export type FirewallPort = { port: number; protocol: "tcp" | "udp" };

export type FirewallState = "inactive" | "open" | "blocked";

/**
 * Determine firewall state from firewalld's allowed services and ports.
 */
export function evaluateFirewalldState(
  allowedServices: string[],
  allowedPorts: string[],
  opts: { firewalldServices: string[]; ports: FirewallPort[] }
): FirewallState {
  const serviceAllowed = opts.firewalldServices.some((s) => allowedServices.includes(s));
  const portsAllowed = opts.ports.every(({ port, protocol }) =>
    allowedPorts.includes(`${port}/${protocol}`)
  );
  return serviceAllowed || portsAllowed ? "open" : "blocked";
}

const ufwRuleAllowed = (statusOutput: string, target: string): boolean => {
  const escaped = target.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  return new RegExp(`^${escaped}(?: \\(v6\\))?\\s+(?:ALLOW|LIMIT)\\b`, "m").test(statusOutput);
};

/**
 * Determine firewall state from `ufw status` output.
 */
export function evaluateUfwState(
  statusOutput: string,
  opts: { ufwAppProfiles: string[]; ports: FirewallPort[] }
): FirewallState {
  if (!/^Status:\s*active/m.test(statusOutput)) {
    return "inactive";
  }
  const profileAllowed = opts.ufwAppProfiles.some((profile) =>
    ufwRuleAllowed(statusOutput, profile)
  );
  const portsAllowed = opts.ports.every(
    ({ port, protocol }) =>
      ufwRuleAllowed(statusOutput, `${port}/${protocol}`) ||
      // `ufw allow 445` creates a bare port rule covering both protocols
      ufwRuleAllowed(statusOutput, `${port}`)
  );
  return profileAllowed || portsAllowed ? "open" : "blocked";
}
