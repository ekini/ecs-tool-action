import * as core from '@actions/core'
import {
  ECSClient,
  DescribeServicesCommand,
  DescribeTaskDefinitionCommand,
  RegisterTaskDefinitionCommand,
  UpdateServiceCommand,
  DeregisterTaskDefinitionCommand,
  ListServiceDeploymentsCommand,
  DescribeServiceDeploymentsCommand,
  waitUntilServicesStable,
  ContainerDefinition,
  ServiceDeploymentStatus,
  UpdateServiceCommandOutput
} from '@aws-sdk/client-ecs'

export interface DeployConfig {
  cluster: string
  services: string[]
  imageTag: string
  imageTags: string[]
  workDir: string
  rollbackOnFail: boolean
  eagerDeployment: boolean
  waitTimeoutMinutes: number
}

interface ServiceDeployResult {
  service: string
  success: boolean
  newTaskDefinitionArn?: string
  previousTaskDefinitionArn?: string
  error?: Error
}

/**
 * Deploy multiple ECS services in parallel
 */
export async function deployServices(config: DeployConfig): Promise<{
  exitCode: number
  taskDefinitionArns: string[]
  error?: Error
}> {
  const client = new ECSClient({})

  core.info(
    `Deploying services to cluster ${config.cluster}: ${config.services.join(', ')}`
  )

  const results: ServiceDeployResult[] = await Promise.all(
    config.services.map((service) =>
      deployService(client, config, service).catch(
        (error): ServiceDeployResult => ({
          service,
          success: false,
          error: error instanceof Error ? error : new Error(String(error))
        })
      )
    )
  )

  const taskDefinitionArns: string[] = []
  let hasFailure = false

  for (const result of results) {
    if (result.success && result.newTaskDefinitionArn) {
      taskDefinitionArns.push(result.newTaskDefinitionArn)
    } else {
      hasFailure = true
      core.error(`Service ${result.service} failed: ${result.error?.message}`)
    }
  }

  // Handle rollback if any service failed and rollback is enabled
  if (hasFailure && config.rollbackOnFail) {
    core.info('One or more services failed to deploy. Initiating rollback...')
    await Promise.all(
      results
        .filter((r) => r.previousTaskDefinitionArn)
        .map(async (r) => {
          try {
            await rollbackService(
              client,
              config.cluster,
              r.service,
              r.previousTaskDefinitionArn!,
              config.eagerDeployment,
              config.waitTimeoutMinutes
            )
            core.info(`Rolled back service ${r.service}`)
          } catch (error) {
            core.error(
              `Failed to rollback service ${r.service}: ${error instanceof Error ? error.message : String(error)}`
            )
          }
        })
    )
  }

  return {
    exitCode: hasFailure ? 127 : 0,
    taskDefinitionArns,
    error: hasFailure
      ? new Error('One or more services failed to deploy')
      : undefined
  }
}

/**
 * Deploy a single ECS service
 */
async function deployService(
  client: ECSClient,
  config: DeployConfig,
  service: string
): Promise<ServiceDeployResult> {
  core.info(`[${service}] Starting deployment`)

  // 1. Describe the service to get current task definition
  const describeResult = await client.send(
    new DescribeServicesCommand({
      cluster: config.cluster,
      services: [service]
    })
  )

  if (describeResult.failures && describeResult.failures.length > 0) {
    const failures = describeResult.failures
      .map((f) => `${f.arn}: ${f.reason}`)
      .join(', ')
    throw new Error(`Failed to describe service: ${failures}`)
  }

  if (!describeResult.services || describeResult.services.length === 0) {
    throw new Error(`Service ${service} not found`)
  }

  const ecsService = describeResult.services[0]
  const previousTaskDefinitionArn = ecsService.taskDefinition

  // 2. Describe the current task definition
  const taskDefResult = await client.send(
    new DescribeTaskDefinitionCommand({
      taskDefinition: previousTaskDefinitionArn
    })
  )

  if (!taskDefResult.taskDefinition) {
    throw new Error('Failed to get task definition')
  }

  const taskDef = taskDefResult.taskDefinition

  // 3. Modify container images if needed
  const containerDefinitions = modifyContainerImages(
    taskDef.containerDefinitions || [],
    config.imageTag,
    config.imageTags,
    config.workDir
  )

  // 4. Register new task definition
  const registerResult = await client.send(
    new RegisterTaskDefinitionCommand({
      containerDefinitions,
      cpu: taskDef.cpu,
      executionRoleArn: taskDef.executionRoleArn,
      family: taskDef.family,
      memory: taskDef.memory,
      networkMode: taskDef.networkMode,
      placementConstraints: taskDef.placementConstraints,
      requiresCompatibilities: taskDef.compatibilities,
      taskRoleArn: taskDef.taskRoleArn,
      volumes: taskDef.volumes
    })
  )

  const newTaskDefinitionArn = registerResult.taskDefinition?.taskDefinitionArn

  if (!newTaskDefinitionArn) {
    throw new Error('Failed to register new task definition')
  }

  core.info(`[${service}] Registered task definition: ${newTaskDefinitionArn}`)

  // 5. Update the service with new task definition
  try {
    await updateService(
      client,
      ecsService.clusterArn!,
      ecsService.serviceArn!,
      newTaskDefinitionArn,
      config.eagerDeployment,
      config.waitTimeoutMinutes
    )

    core.info(`[${service}] Service deployed successfully`)

    // Deregister the old task definition
    await deregisterTaskDefinition(client, previousTaskDefinitionArn!)
    core.debug(`[${service}] Deregistered old task definition`)

    return {
      service,
      success: true,
      newTaskDefinitionArn,
      previousTaskDefinitionArn
    }
  } catch (error) {
    // Deregister the new task definition on failure
    await deregisterTaskDefinition(client, newTaskDefinitionArn)

    throw error
  }
}

/**
 * Modify container definition images with new tags
 */
function modifyContainerImages(
  containerDefinitions: ContainerDefinition[],
  imageTag: string,
  imageTags: string[],
  workDir: string
): ContainerDefinition[] {
  return containerDefinitions.map((container, index) => {
    const modifiedContainer = { ...container }

    if (container.image) {
      const imageWithTag = container.image.split(':')

      if (imageWithTag.length === 2) {
        let newTag: string | undefined

        if (imageTag) {
          newTag = imageTag
        } else if (imageTags.length > index && imageTags[index]) {
          newTag = imageTags[index]
        }

        if (newTag) {
          // Replace {container_name} placeholder
          newTag = newTag.replace(/{container_name}/g, container.name || '')
          modifiedContainer.image = `${imageWithTag[0]}:${newTag}`
          core.debug(
            `[${container.name}] Image tag changed from ${imageWithTag[1]} to ${newTag}`
          )
        }
      } else {
        core.debug(
          `[${container.name}] Container doesn't have a tag in the image. Skipping.`
        )
      }
    }

    if (workDir) {
      modifiedContainer.workingDirectory = workDir
      core.debug(`[${container.name}] Working directory set to ${workDir}`)
    }

    return modifiedContainer
  })
}

/**
 * Update ECS service and wait for deployment
 */
async function updateService(
  client: ECSClient,
  cluster: string,
  service: string,
  taskDefinition: string,
  eagerDeployment: boolean,
  waitTimeoutMinutes: number
): Promise<void> {
  const updateResult = await client.send(
    new UpdateServiceCommand({
      cluster,
      service,
      taskDefinition
    })
  )

  core.info(`[${service}] Updated service`)

  if (eagerDeployment) {
    await waitUntilDeploymentIsActive(
      client,
      updateResult,
      cluster,
      service,
      waitTimeoutMinutes
    )
  } else {
    const result = await waitUntilServicesStable(
      { client, maxWaitTime: waitTimeoutMinutes * 60 },
      { cluster, services: [service] }
    )

    if (result.state !== 'SUCCESS') {
      throw new Error(`Service failed to stabilize: ${result.reason}`)
    }
  }

  core.info(`[${service}] Service has been deployed`)
}

/**
 * Wait until the deployment is active (eager deployment mode)
 */
async function waitUntilDeploymentIsActive(
  client: ECSClient,
  updateResult: UpdateServiceCommandOutput,
  cluster: string,
  service: string,
  waitTimeoutMinutes: number
): Promise<void> {
  const serviceConfig = updateResult.service

  if (!serviceConfig?.deployments || serviceConfig.deployments.length === 0) {
    throw new Error('No deployments found after update')
  }

  // Sort deployments by creation time to get the latest one
  const sortedDeployments = [...serviceConfig.deployments].sort((a, b) => {
    const aTime = a.createdAt?.getTime() || 0
    const bTime = b.createdAt?.getTime() || 0
    return bTime - aTime
  })

  const latestDeployment = sortedDeployments[0]

  if (!latestDeployment.id) {
    throw new Error('Latest deployment has no ID')
  }

  // Poll for the deployment ARN
  const deploymentArn = await pollForDeploymentArn(
    client,
    cluster,
    service,
    latestDeployment.createdAt!,
    latestDeployment.id
  )

  // Wait for deployment to complete
  await pollDeploymentStatus(client, deploymentArn, waitTimeoutMinutes)
}

/**
 * Poll to find the deployment ARN after service update
 */
async function pollForDeploymentArn(
  client: ECSClient,
  cluster: string,
  service: string,
  createdAt: Date,
  serviceConfigId: string
): Promise<string> {
  for (let i = 0; i < 12; i++) {
    core.info(`[${service}] Polling deployments...`)

    const result = await client.send(
      new ListServiceDeploymentsCommand({
        cluster,
        service,
        createdAt: {
          after: new Date(createdAt.getTime() - 60000)
        }
      })
    )

    for (const deployment of result.serviceDeployments || []) {
      if (deployment.targetServiceRevisionArn) {
        const bits = deployment.targetServiceRevisionArn.split('/')
        const deploymentId = bits[bits.length - 1]
        const configParts = serviceConfigId.split('/')

        if (configParts[configParts.length - 1] === deploymentId) {
          const arn = deployment.serviceDeploymentArn!
          core.info(`[${service}] Found deployment ARN: ${arn}`)
          return arn
        }
      }
    }

    await sleep(5000)
  }

  throw new Error(
    `Timeout when retrieving deployment with service configuration ${serviceConfigId}`
  )
}

/**
 * Poll deployment status until complete or failed
 */
async function pollDeploymentStatus(
  client: ECSClient,
  deploymentArn: string,
  waitTimeoutMinutes: number
): Promise<void> {
  const maxIterations = waitTimeoutMinutes * 6 // 10 seconds per iteration

  for (let i = 0; i < maxIterations; i++) {
    const result = await client.send(
      new DescribeServiceDeploymentsCommand({
        serviceDeploymentArns: [deploymentArn]
      })
    )

    if (!result.serviceDeployments || result.serviceDeployments.length === 0) {
      throw new Error('Deployment not found')
    }

    const deployment = result.serviceDeployments[0]
    const status = deployment.status

    if (status === ServiceDeploymentStatus.SUCCESSFUL) {
      core.info(`Deployment '${deploymentArn}' is complete`)
      return
    }

    if (
      status !== ServiceDeploymentStatus.PENDING &&
      status !== ServiceDeploymentStatus.IN_PROGRESS
    ) {
      throw new Error(
        `Deployment is in '${status}' status (${deployment.statusReason})`
      )
    }

    if (i % 3 === 0) {
      core.info(`Deployment is in ${status}`)
    }

    await sleep(10000)
  }

  throw new Error('Timeout waiting for the deployment to complete')
}

/**
 * Rollback service to previous task definition
 */
async function rollbackService(
  client: ECSClient,
  cluster: string,
  service: string,
  taskDefinition: string,
  eagerDeployment: boolean,
  waitTimeoutMinutes: number
): Promise<void> {
  core.info(`[${service}] Rolling back to task definition: ${taskDefinition}`)

  await updateService(
    client,
    cluster,
    service,
    taskDefinition,
    eagerDeployment,
    waitTimeoutMinutes
  )
}

/**
 * Deregister a task definition
 */
async function deregisterTaskDefinition(
  client: ECSClient,
  taskDefinition: string
): Promise<void> {
  try {
    await client.send(
      new DeregisterTaskDefinitionCommand({
        taskDefinition
      })
    )
    core.debug(`Deregistered task definition: ${taskDefinition}`)
  } catch (error) {
    core.warning(
      `Failed to deregister task definition ${taskDefinition}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

/**
 * Sleep for specified milliseconds
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
