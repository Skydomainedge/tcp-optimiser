import { execReadOnly, toast } from './kernelsu.js';
import { createReadCoordinator, isWriteBlocked } from './state.js';
import I18N from './i18n.js';

// force_apply is a daemon-consumed, one-shot marker, but the web bridge has no
// acknowledgement channel for its consumption or for the daemon's apply result.
// Therefore this affordance deliberately performs read-only re-verification.
const coordinator = createReadCoordinator('policy-request-readonly', readPolicyState, { ttlMs: 0 });

async function readPolicyState(force = true) {
  const { stdout } = await execReadOnly([
    'printf "iface="; ip route get 1.1.1.1 2>/dev/null | awk \'{for(i=1;i<=NF;i++) if($i=="dev"){print $(i+1); exit}}\'',
    'printf "algo="; cat /proc/sys/net/ipv4/tcp_congestion_control 2>/dev/null || true',
    'printf "qdisc="; cat /proc/sys/net/core/default_qdisc 2>/dev/null || true',
    'printf "pacing="; cat /proc/sys/net/ipv4/tcp_pacing_ca_ratio /proc/sys/net/ipv4/tcp_pacing_ss_ratio 2>/dev/null | tr "\\n" " "',
  ].join('; '), 10000);
  return stdout.trim();
}

export function installPolicyRequest(button, { confirm = message => window.confirm(message) } = {}) {
  if (!button) return () => {};
  const onClick = async () => {
    if (!confirm(I18N.t('policy_request_readonly_confirm'))) return;
    if (isWriteBlocked()) { toast(I18N.t('policy_request_pending')); return; }
    button.disabled = true;
    try {
      const observed = await coordinator.read(true);
      toast(`${I18N.t('policy_request_readonly_result')}\n${observed || I18N.t('policy_request_no_data')}`);
    } catch {
      toast(I18N.t('policy_request_readonly_failed'));
    } finally {
      button.disabled = false;
    }
  };
  button.addEventListener('click', onClick);
  return () => button.removeEventListener('click', onClick);
}
