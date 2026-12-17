import { RendererProcess } from '@lvce-editor/rpc-registry'
import type { NotificationCenterState } from '../NotificationCenterState/NotificationCenterState.ts'
import type { RenderCommand } from '../RenderCommand/RenderCommand.ts'
import * as States from '../NotificationCenterStates/NotificationCenterStates.ts'

export const queueRender = (
  uid: number,
  commands: readonly RenderCommand[],
  oldState: NotificationCenterState,
  renderedState: NotificationCenterState,
): readonly RenderCommand[] | Promise<readonly RenderCommand[]> => {
  States.set(uid, renderedState, renderedState)
  if (!RendererProcess.isConnected() || commands.length === 0) {
    return commands
  }
  return queueDirect(uid, commands, oldState, renderedState)
}

const isWorkerCommand = (command: RenderCommand): boolean =>
  ['Viewlet.setFocusContext', 'Viewlet.setAdditionalFocus', 'Viewlet.unsetAdditionalFocus'].includes(command[0])

const queueDirect = async (
  uid: number,
  commands: readonly RenderCommand[],
  oldState: NotificationCenterState,
  renderedState: NotificationCenterState,
): Promise<readonly RenderCommand[]> => {
  const workerCommands = commands.filter(isWorkerCommand)
  const processCommands = commands.filter((command) => !isWorkerCommand(command))
  try {
    const transactionId = await RendererProcess.invoke('Viewlet.queueCommands', uid, [...processCommands, ['Viewlet.setUid', uid, uid]])
    return [...workerCommands, ['Viewlet.commitPending', uid, transactionId]]
  } catch (error) {
    // The view can be disposed while the render is queued, so the registry may no longer have its state.
    const current = States.get(uid) as ReturnType<typeof States.get> | undefined
    if (current?.oldState === renderedState) {
      States.set(uid, oldState, current.newState, current.scheduledState)
    }
    throw error
  }
}
