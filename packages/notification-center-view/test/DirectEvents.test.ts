import type { Rpc } from '@lvce-editor/rpc'
import { beforeEach, expect, jest, test } from '@jest/globals'
import { ExtensionManagementWorker, RendererWorker } from '@lvce-editor/rpc-registry'

const directState: { commands: Readonly<Record<string, (...args: readonly unknown[]) => Promise<void>>> } = { commands: {} }
const processInvoke = jest.fn<(...args: readonly unknown[]) => Promise<unknown>>()
const extensionInvoke = jest.fn<(...args: readonly unknown[]) => Promise<unknown>>()
const createRpc = jest.fn(async (options: Readonly<{ commandMap: Readonly<Record<string, (...args: readonly unknown[]) => Promise<void>>> }>) => {
  directState.commands = options.commandMap
  return { invoke: processInvoke }
})
// eslint-disable-next-line jest/no-restricted-jest-methods
jest.unstable_mockModule('@lvce-editor/rpc', () => ({
  LazyTransferMessagePortRpcParent: {},
  PlainMessagePortRpc: { create: createRpc },
  WebWorkerRpcClient: { create: async (): Promise<unknown> => ({ invoke: processInvoke }) },
}))

const States = await import('../src/parts/NotificationCenterStates/NotificationCenterStates.ts')
const { create } = await import('../src/parts/Create/Create.ts')
const { commandMap } = await import('../src/parts/CommandMap/CommandMap.ts')
const { handleMessagePort } = await import('../src/parts/HandleMessagePort/HandleMessagePort.ts')
const { queueRender } = await import('../src/parts/QueueRender/QueueRender.ts')
const workerInvoke = jest.fn<(...args: readonly unknown[]) => Promise<unknown>>()

beforeEach(async () => {
  jest.clearAllMocks()
  workerInvoke.mockResolvedValue(undefined)
  processInvoke.mockResolvedValue(17)
  extensionInvoke.mockResolvedValue(undefined)
  RendererWorker.set({ invoke: workerInvoke } as unknown as Rpc)
  ExtensionManagementWorker.set({ invoke: extensionInvoke } as unknown as Rpc)
  States.registerCommands(commandMap)
  create(1)
  await handleMessagePort({} as MessagePort)
})

test('dispatches a real input command directly and requests a frame without forwarding it', async () => {
  await directState.commands['Viewlet.executeViewletCommand'](1, 'handleClick', 'clear')
  expect(extensionInvoke).toHaveBeenCalledWith('Extensions.clearNotifications')
  expect(States.get(1).newState).toMatchObject({ notifications: [] })
  expect(workerInvoke.mock.calls).toStrictEqual([['Viewlet.requestRender', 1]])
})

test('serializes mutations, recovers from command failure and ignores disposed work', async () => {
  const { promise, resolve } = Promise.withResolvers<void>()
  States.registerCommands({
    'NotificationCenter.fail': States.wrapCommand(() => {
      throw new Error('command failed')
    }),
    'NotificationCenter.last': States.wrapCommand((state) => ({ ...state, testValue: 'last' })),
    'NotificationCenter.wait': States.wrapCommand(async (state) => {
      await promise
      return { ...state, testValue: 'first' }
    }),
  })
  const first = directState.commands['Viewlet.executeViewletCommand'](1, 'wait')
  const last = directState.commands['Viewlet.executeViewletCommand'](1, 'last')
  resolve()
  await Promise.all([first, last])
  expect(States.get(1).newState).toMatchObject({ testValue: 'last' })
  await expect(directState.commands['Viewlet.executeViewletCommand'](1, 'fail')).rejects.toThrow('command failed')
  await directState.commands['Viewlet.executeViewletCommand'](1, 'last')
  States.dispose(1)
  await directState.commands['Viewlet.executeViewletCommand'](1, 'last')
  expect(States.get(1)).toBeUndefined()
})

test('queues DOM patches, retains focus state locally and preserves updates during rendering', async () => {
  const baseline = States.get(1).newState
  const rendered = { ...baseline }
  States.set(1, baseline, rendered)
  const { promise, resolve } = Promise.withResolvers<number>()
  processInvoke.mockImplementationOnce(() => promise)
  const pending = queueRender(
    1,
    [
      ['Viewlet.setDom2', 1, []],
      ['Viewlet.setFocusContext', 1, 99],
    ],
    baseline,
    rendered,
  )
  const newer = { ...rendered }
  States.set(1, rendered, newer)
  resolve(21)
  expect(await pending).toStrictEqual([
    ['Viewlet.setFocusContext', 1, 99],
    ['Viewlet.commitPending', 1, 21],
  ])
  expect(processInvoke).toHaveBeenCalledWith('Viewlet.queueCommands', 1, [
    ['Viewlet.setDom2', 1, []],
    ['Viewlet.setUid', 1, 1],
  ])
  expect(States.get(1).newState).toBe(newer)
  expect(queueRender(1, [], rendered, newer)).toStrictEqual([])
})

test('retries from the previous baseline after a queue failure without reviving a disposed view', async () => {
  const baseline = States.get(1).newState
  const rendered = { ...baseline }
  const newer = { ...rendered }
  const { promise, reject } = Promise.withResolvers<number>()
  processInvoke.mockImplementationOnce(() => promise)
  const pending = queueRender(1, [['Viewlet.setDom2', 1, []]], baseline, rendered)
  States.set(1, rendered, newer)
  reject(new Error('queue failed'))
  await expect(pending).rejects.toThrow('queue failed')
  expect(States.get(1)).toMatchObject({ newState: newer, oldState: baseline })
  processInvoke.mockImplementationOnce(async () => {
    States.dispose(1)
    throw new Error('disposed')
  })
  await expect(queueRender(1, [['Viewlet.setDom2', 1, []]], baseline, newer)).rejects.toThrow('disposed')
  expect(States.get(1)).toBeUndefined()
})

test('accepts reentrant notification callbacks while an input command awaits extension management', async () => {
  const { handleNotificationsChangedAll } = await import('../src/parts/HandleNotificationsChangedAll/HandleNotificationsChangedAll.ts')
  extensionInvoke.mockImplementationOnce(async () => {
    await handleNotificationsChangedAll([{ extensionId: 'other', id: 42, message: 'new', type: 'info' }])
  })
  await directState.commands['Viewlet.executeViewletCommand'](1, 'handleClick', 'clear')
  expect(States.get(1).newState.notifications).toStrictEqual([expect.objectContaining({ id: 42 })])
})

test('render captures changes that arrive after diff and returns an ordered commit marker', async () => {
  const { render2 } = await import('../src/parts/Render2/Render2.ts')
  const { diff2 } = await import('../src/parts/Diff2/Diff2.ts')
  const previousDiff = diff2(1)
  const { newState, oldState } = States.get(1)
  States.set(1, oldState, { ...newState, notifications: [{ extensionId: 'example', id: 2, message: 'ready', type: 'info' }] })
  expect(await render2(1, previousDiff)).toStrictEqual([['Viewlet.commitPending', 1, 17]])
  expect(processInvoke).toHaveBeenCalledWith('Viewlet.queueCommands', 1, [expect.arrayContaining(['Viewlet.setDom2', 1]), ['Viewlet.setUid', 1, 1]])
  expect(await render2(1, [])).toStrictEqual([])
})

test('secondary ports preserve the renderer-process connection used for patch commits', async () => {
  const secondaryInvoke = jest.fn<(...args: readonly unknown[]) => Promise<unknown>>().mockResolvedValue(99)
  createRpc.mockResolvedValueOnce({ invoke: secondaryInvoke })
  await handleMessagePort({} as MessagePort, false)
  const { newState, oldState } = States.get(1)
  await queueRender(1, [['Viewlet.setDom2', 1, []]], oldState, newState)
  expect(processInvoke).toHaveBeenCalledWith('Viewlet.queueCommands', 1, expect.any(Array))
  expect(secondaryInvoke).not.toHaveBeenCalled()
})
