import { server as defaultServer, Server, Command } from "@45drives/houston-common-lib";
import { pushNotification, Notification } from "@45drives/houston-common-ui";
import { ok, okAsync, ResultAsync } from "neverthrow";
import {
  evaluateFirewalldState,
  evaluateUfwState,
  type FirewallPort,
  type FirewallState,
} from "@/common/firewall-rules";

export type { FirewallPort, FirewallState };

export type FirewallCheckOptions = {
  /**
   * Human-readable name of the sharing service, e.g. "Samba".
   * Also used as the deduplication key for warning notifications.
   */
  serviceLabel: string;
  /**
   * firewalld service names that satisfy the check, e.g. ["samba"]
   */
  firewalldServices: string[];
  /**
   * ufw application profile names that satisfy the check, e.g. ["Samba"]
   */
  ufwAppProfiles: string[];
  /**
   * Ports that must all be allowed if no firewalld service/ufw profile matched
   */
  ports: FirewallPort[];
  server?: Server;
};

const checkFirewalld = (
  server: Server,
  opts: FirewallCheckOptions
): ResultAsync<FirewallState, never> =>
  server
    .execute(new Command(["firewall-cmd", "--state"], { superuser: "try" }), false)
    .map((proc) => proc.exitStatus === 0 && proc.getStdout().trim() === "running")
    .andThen((running): ResultAsync<FirewallState, Error> => {
      if (!running) {
        return okAsync("inactive");
      }
      return ResultAsync.combine([
        server
          .execute(new Command(["firewall-cmd", "--list-services"], { superuser: "try" }), false)
          .map((proc) => proc.getStdout().trim().split(/\s+/)),
        server
          .execute(new Command(["firewall-cmd", "--list-ports"], { superuser: "try" }), false)
          .map((proc) => proc.getStdout().trim().split(/\s+/)),
      ]).map(([allowedServices, allowedPorts]) =>
        evaluateFirewalldState(allowedServices, allowedPorts, opts)
      );
    })
    // firewalld not installed or not queryable by this user
    .orElse(() => ok("inactive" as const));

const checkUfw = (server: Server, opts: FirewallCheckOptions): ResultAsync<FirewallState, never> =>
  server
    .execute(new Command(["ufw", "status"], { superuser: "try" }), false)
    .map((proc) => (proc.exitStatus === 0 ? proc.getStdout() : ""))
    .map((statusOutput) => evaluateUfwState(statusOutput, opts))
    // ufw not installed or not queryable by this user
    .orElse(() => ok("inactive" as const));

const activeWarnings = new Map<string, Notification>();

const jumpToFirewallSettings = () => {
  (cockpit as unknown as { jump?: (path: string | string[], host?: string) => void }).jump?.(
    "/network/firewall"
  );
};

type FirewallBackend = "firewalld" | "ufw";

const buildFixHint = (backend: FirewallBackend, opts: FirewallCheckOptions): string => {
  if (backend === "firewalld") {
    const fixes: string[] = [];
    const [firewalldService] = opts.firewalldServices;
    if (firewalldService) {
      fixes.push(`firewall-cmd --permanent --add-service=${firewalldService}`);
    }
    fixes.push(
      ...opts.ports.map(({ port, protocol }) => `firewall-cmd --permanent --add-port=${port}/${protocol}`)
    );
    return `${fixes.join("\n  or: ")}\nthen: firewall-cmd --reload`;
  }
  const fixes: string[] = [];
  const [ufwAppProfile] = opts.ufwAppProfiles;
  if (ufwAppProfile) {
    fixes.push(`ufw allow ${ufwAppProfile}`);
  }
  fixes.push(...opts.ports.map(({ port, protocol }) => `ufw allow ${port}/${protocol}`));
  return fixes.join("\n  or: ");
};

/**
 * Check whether the active system firewall (firewalld or ufw) allows the given
 * service/ports, pushing a persistent warning notification when blocked.
 * Does nothing if no supported firewall is active or it cannot be queried.
 */
export function checkFirewallPortsOpen(
  opts: FirewallCheckOptions
): ResultAsync<FirewallState, never> {
  const _ = cockpit.gettext;
  const server = opts.server ?? defaultServer;
  return checkFirewalld(server, opts)
    .andThen((state): ResultAsync<{ backend: FirewallBackend; state: FirewallState }, never> =>
      state === "inactive"
        ? checkUfw(server, opts).map((ufwState) => ({ backend: "ufw" as const, state: ufwState }))
        : okAsync({ backend: "firewalld" as const, state })
    )
    .map(({ backend, state }) => {
      activeWarnings.get(opts.serviceLabel)?.remove();
      activeWarnings.delete(opts.serviceLabel);
      if (state === "blocked") {
        const portList = opts.ports.map(({ port, protocol }) => `${port}/${protocol}`).join(", ");
        const [firewalldService] = opts.firewalldServices;
        const uiHint =
          backend === "firewalld" && firewalldService
            ? _("To fix: click 'Firewall Settings' below, then 'Add services' on your active zone and search for") +
              ` '${firewalldService}'.\n\n` +
              _("Or run as root:")
            : _("To fix, run as root:");
        const notification = new Notification(
          `${opts.serviceLabel} ` + _("ports may be blocked by the firewall"),
          _("The system firewall") +
            ` (${backend}) ` +
            _("is active and does not appear to allow") +
            ` ${portList}. ` +
            _("Clients may not be able to connect.") +
            "\n\n" +
            uiHint +
            `\n  ${buildFixHint(backend, opts)}\n\n` +
            _("Then click 'Check again' below."),
          "warning",
          "never"
        );
        if (backend === "firewalld") {
          // Cockpit's Firewall page only manages firewalld
          notification.addAction(_("Firewall Settings"), () => jumpToFirewallSettings(), false);
        }
        notification.addAction(_("Check again"), async () => {
          await checkFirewallPortsOpen(opts);
        });
        activeWarnings.set(opts.serviceLabel, pushNotification(notification));
      }
      return state;
    });
}
