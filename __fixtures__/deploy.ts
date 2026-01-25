import { jest } from '@jest/globals'
import type { deployServices as DeployServicesType } from '../src/deploy.js'

export const deployServices = jest.fn<typeof DeployServicesType>()
