import * as core from '@actions/core'
import { deployServices, DeployConfig } from './deploy.js'

/**
 * The main function for the action.
 *
 * @returns Resolves when the action is complete.
 */
export async function run(): Promise<void> {
  try {
    // Get inputs
    const cluster = core.getInput('cluster', { required: true })
    const servicesInput = core.getInput('services', { required: true })
    const imageTag = core.getInput('image-tag')
    const imageTagsInput = core.getInput('image-tags')
    const workDir = core.getInput('workdir')
    const rollbackOnFail = core.getBooleanInput('rollback-on-fail')
    const eagerDeployment = core.getBooleanInput('eager-deployment')
    const waitTimeout = parseInt(core.getInput('wait-timeout'), 10) || 10

    // Parse comma-separated lists
    const services = servicesInput
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0)

    const imageTags = imageTagsInput
      ? imageTagsInput.split(',').map((s) => s.trim())
      : []

    if (services.length === 0) {
      throw new Error('At least one service must be specified')
    }

    core.debug(`Cluster: ${cluster}`)
    core.debug(`Services: ${services.join(', ')}`)
    core.debug(`Image tag: ${imageTag || '(not set)'}`)
    core.debug(`Image tags: ${imageTags.join(', ') || '(not set)'}`)
    core.debug(`Work directory: ${workDir || '(not set)'}`)
    core.debug(`Rollback on fail: ${rollbackOnFail}`)
    core.debug(`Eager deployment: ${eagerDeployment}`)
    core.debug(`Wait timeout: ${waitTimeout} minutes`)

    const config: DeployConfig = {
      cluster,
      services,
      imageTag,
      imageTags,
      workDir,
      rollbackOnFail,
      eagerDeployment,
      waitTimeoutMinutes: waitTimeout
    }

    const result = await deployServices(config)

    // Set outputs
    core.setOutput(
      'task-definition-arns',
      JSON.stringify(result.taskDefinitionArns)
    )

    if (result.exitCode !== 0) {
      core.setFailed(result.error?.message || 'Deployment failed')
    }
  } catch (error) {
    // Fail the workflow run if an error occurs
    if (error instanceof Error) {
      core.setFailed(error.message)
    } else {
      core.setFailed(String(error))
    }
  }
}
