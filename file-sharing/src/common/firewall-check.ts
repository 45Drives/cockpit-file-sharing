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
    .andThen((state) => (state === "inactive" ? checkUfw(server, opts) : okAsync(state)))
    .map((state) => {
      activeWarnings.get(opts.serviceLabel)?.remove();
      activeWarnings.delete(opts.serviceLabel);
      if (state === "blocked") {
        const portList = opts.ports.map(({ port, protocol }) => `${port}/${protocol}`).join(", ");
        const notification = pushNotification(
          new Notification(
            `${opts.serviceLabel} ` + _("ports may be blocked by the firewall"),
            _("The system firewall is active and does not appear to allow") +
              ` ${portList}. ` +
              _(
                "Clients may not be able to connect until these ports are opened in your firewall settings."
              ),
            "warning",
            "never"
          ).addAction(_("Firewall Settings"), () => jumpToFirewallSettings(), false)
        );
        activeWarnings.set(opts.serviceLabel, notification);
      }
      return state;
    });
}
