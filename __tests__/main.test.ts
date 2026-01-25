/**
 * Unit tests for the action's main functionality, src/main.ts
 *
 * To mock dependencies in ESM, you can create fixtures that export mock
 * functions and objects. For example, the core module is mocked in this test,
 * so that the actual '@actions/core' module is not imported.
 */
import { jest } from '@jest/globals'
import * as core from '../__fixtures__/core.js'
import { deployServices } from '../__fixtures__/deploy.js'

// Mocks should be declared before the module being tested is imported.
jest.unstable_mockModule('@actions/core', () => core)
jest.unstable_mockModule('../src/deploy.js', () => ({ deployServices }))

// The module being tested should be imported dynamically. This ensures that the
// mocks are used in place of any actual dependencies.
const { run } = await import('../src/main.js')

describe('main.ts', () => {
  beforeEach(() => {
    // Set default input values
    core.getInput.mockImplementation((name: string) => {
      switch (name) {
        case 'cluster':
          return 'test-cluster'
        case 'services':
          return 'service1,service2'
        case 'image-tag':
          return 'v1.0.0'
        case 'image-tags':
          return ''
        case 'workdir':
          return ''
        case 'wait-timeout':
          return '10'
        default:
          return ''
      }
    })

    core.getBooleanInput.mockImplementation((name: string) => {
      switch (name) {
        case 'rollback-on-fail':
          return true
        case 'eager-deployment':
          return false
        default:
          return false
      }
    })

    // Mock successful deployment
    deployServices.mockResolvedValue({
      exitCode: 0,
      taskDefinitionArns: [
        'arn:aws:ecs:us-east-1:123456789:task-definition/test:1'
      ]
    })
  })

  afterEach(() => {
    jest.resetAllMocks()
  })

  it('Deploys services successfully', async () => {
    await run()

    // Verify deployServices was called with correct config
    expect(deployServices).toHaveBeenCalledWith({
      cluster: 'test-cluster',
      services: ['service1', 'service2'],
      imageTag: 'v1.0.0',
      imageTags: [],
      workDir: '',
      rollbackOnFail: true,
      eagerDeployment: false,
      waitTimeoutMinutes: 10
    })

    // Verify task-definition-arns output was set
    expect(core.setOutput).toHaveBeenCalledWith(
      'task-definition-arns',
      JSON.stringify(['arn:aws:ecs:us-east-1:123456789:task-definition/test:1'])
    )

    // Verify no failure was set
    expect(core.setFailed).not.toHaveBeenCalled()
  })

  it('Sets a failed status on deployment failure', async () => {
    deployServices.mockResolvedValue({
      exitCode: 127,
      taskDefinitionArns: [],
      error: new Error('Service deployment failed')
    })

    await run()

    expect(core.setFailed).toHaveBeenCalledWith('Service deployment failed')
  })

  it('Handles missing cluster input', async () => {
    core.getInput.mockImplementation(
      (name: string, options?: { required?: boolean }) => {
        if (name === 'cluster' && options?.required) {
          throw new Error('Input required and not supplied: cluster')
        }
        return ''
      }
    )

    await run()

    expect(core.setFailed).toHaveBeenCalledWith(
      'Input required and not supplied: cluster'
    )
  })

  it('Handles missing services input', async () => {
    core.getInput.mockImplementation((name: string) => {
      if (name === 'cluster') return 'test-cluster'
      if (name === 'services') return ''
      return ''
    })

    await run()

    expect(core.setFailed).toHaveBeenCalledWith(
      'At least one service must be specified'
    )
  })

  it('Parses image-tags correctly', async () => {
    core.getInput.mockImplementation((name: string) => {
      switch (name) {
        case 'cluster':
          return 'test-cluster'
        case 'services':
          return 'service1'
        case 'image-tag':
          return ''
        case 'image-tags':
          return 'tag1,tag2,tag3'
        case 'workdir':
          return '/app'
        case 'wait-timeout':
          return '15'
        default:
          return ''
      }
    })

    await run()

    expect(deployServices).toHaveBeenCalledWith(
      expect.objectContaining({
        imageTags: ['tag1', 'tag2', 'tag3'],
        workDir: '/app',
        waitTimeoutMinutes: 15
      })
    )
  })
})
