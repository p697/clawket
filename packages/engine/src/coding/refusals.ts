import { changeRefusal, runRefusal, sendRefusal } from '@clawket/agent-protocol';
import { ClaudeChoiceRefused } from '@clawket/bridge-runtime/engine';
import { Refused } from '@clawket/inbox';

/** Where dispatch may have happened, leave it unknown. No provider text goes to a device. */
export function refusal(error: unknown, operation: 'send' | 'run' | 'change', agent: string): never {
  if (!(error instanceof Error)) throw error;
  if (error instanceof ClaudeChoiceRefused) throw new Refused({ say: error.what === 'level' ? 'error.level' : 'error.modelGone' });
  const { message } = error;
  if (operation === 'change') {
    switch (changeRefusal(message)) {
      case 'change_busy': throw new Refused({ say: 'error.modelBusy' });
      case 'change_folder_gone': throw new Refused({ say: 'error.projectGone' });
      case 'change_name_taken': throw new Refused({ say: 'error.nameTaken' });
      case 'change_full': throw new Refused({ say: 'error.tooMany', with: { agent } });
      case 'change_choice_gone': throw new Refused({ say: 'error.modelGone' });
      case 'change_not_here': throw new Refused({ say: 'error.unsupported' });
    }
  } else if (operation === 'send') {
    switch (sendRefusal(message)) {
      case 'send_in_use': throw new Refused({ say: 'route.inOtherProgram' });
      case 'send_task_running': throw new Refused({ say: 'error.busy', with: { agent } });
      case 'send_settings_unconfirmed': throw new Refused({ say: 'route.confirmSettings' });
      case 'send_node_outdated': throw new Refused({ say: 'error.nodeOld' });
      case 'send_agent_start': throw new Refused({ say: 'seat.startFailed' });
      case 'send_folder_access': throw new Refused({ say: 'error.folderAccess' });
      case 'send_bridge_outdated': throw new Refused({ say: 'error.unsupported' });
    }
  } else {
    switch (runRefusal(message)) {
      case 'run_over':
      case 'run_changed': throw new Refused({ say: 'error.justFinished' });
      case 'run_in_app': throw new Refused({ say: 'route.inOtherProgram' });
      case 'run_unsupported': throw new Refused({ say: 'error.unsupported' });
    }
  }
  throw error;
}
