# ECS Deploy Action (highly experimental)

A GitHub Action to deploy ECS services with updated task definitions. This is a
TypeScript implementation of the [ecs-tool](https://github.com/ekini/ecs-tool)
deploy functionality.

## Features

- Deploy multiple ECS services in parallel
- Update container image tags in task definitions
- Support for per-container image tags or a single global tag
- Automatic rollback on deployment failure
- Two deployment modes:
  - Standard: Wait for service stability
  - Eager: Wait only for deployment to succeed (faster)
- Deregister old task definitions after successful deployment

## Inputs

| Input              | Description                                                                               | Required | Default |
| ------------------ | ----------------------------------------------------------------------------------------- | -------- | ------- |
| `cluster`          | ECS cluster name                                                                          | Yes      | -       |
| `services`         | Comma-separated list of ECS service names to deploy                                       | Yes      | -       |
| `image-tag`        | Image tag to use for all containers (takes precedence over image-tags)                    | No       | `''`    |
| `image-tags`       | Comma-separated list of image tags (one per container in order)                           | No       | `''`    |
| `workdir`          | Working directory to set in container definitions                                         | No       | `''`    |
| `rollback-on-fail` | Whether to rollback to previous task definition on failure                                | No       | `true`  |
| `eager-deployment` | Only wait until current deployment is successful instead of waiting for service stability | No       | `false` |
| `wait-timeout`     | Maximum time to wait for deployment in minutes                                            | No       | `10`    |

## Outputs

| Output                 | Description                                   |
| ---------------------- | --------------------------------------------- |
| `task-definition-arns` | JSON array of registered task definition ARNs |

## Usage

### Basic Usage

```yaml
steps:
  - name: Configure AWS Credentials
    uses: aws-actions/configure-aws-credentials@v4
    with:
      aws-region: us-east-1
      role-to-assume: arn:aws:iam::123456789012:role/deploy-role

  - name: Deploy ECS Services
    uses: ekini/ecs-tool-action@v1
    with:
      cluster: my-cluster
      services: my-service
      image-tag: ${{ github.sha }}
```

### Deploy Multiple Services

```yaml
steps:
  - name: Deploy ECS Services
    uses: ekini/ecs-tool-action@v1
    with:
      cluster: production
      services: api-service,worker-service,scheduler-service
      image-tag: v1.2.3
```

### Per-Container Image Tags

When deploying services with multiple containers in their task definitions, you
can specify different tags for each container:

```yaml
steps:
  - name: Deploy ECS Service
    uses: ekini/ecs-tool-action@v1
    with:
      cluster: production
      services: my-service
      image-tags: v1.2.3,v2.0.0,latest
```

### Using Container Name Placeholder

You can use `{container_name}` as a placeholder in the image tag, which will be
replaced with the actual container name:

```yaml
steps:
  - name: Deploy ECS Service
    uses: ekini/ecs-tool-action@v1
    with:
      cluster: production
      services: my-service
      image-tag: ${{ github.sha }}-{container_name}
```

### Eager Deployment Mode

For faster deployments, use eager mode which only waits for the deployment to
succeed rather than waiting for service stability:

```yaml
steps:
  - name: Deploy ECS Service
    uses: ekini/ecs-tool-action@v1
    with:
      cluster: production
      services: my-service
      image-tag: v1.2.3
      eager-deployment: true
      wait-timeout: 5
```

### Disable Rollback

```yaml
steps:
  - name: Deploy ECS Service
    uses: ekini/ecs-tool-action@v1
    with:
      cluster: production
      services: my-service
      image-tag: v1.2.3
      rollback-on-fail: false
```

## How It Works

1. **Describe Service**: Gets the current service configuration and task
   definition
2. **Modify Task Definition**: Updates container image tags and/or working
   directory
3. **Register New Task Definition**: Creates a new task definition revision
4. **Update Service**: Updates the service to use the new task definition
5. **Wait for Deployment**: Waits for the deployment to complete or service to
   stabilize
6. **Cleanup**: Deregisters the old task definition (or the new one if
   deployment failed)

If any service fails to deploy and `rollback-on-fail` is enabled, the action
will attempt to rollback all services to their previous task definitions.

## Required IAM Permissions

The action requires the following IAM permissions:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "ecs:DescribeServices",
        "ecs:DescribeTaskDefinition",
        "ecs:RegisterTaskDefinition",
        "ecs:UpdateService",
        "ecs:DeregisterTaskDefinition",
        "ecs:ListServiceDeployments",
        "ecs:DescribeServiceDeployments"
      ],
      "Resource": "*"
    }
  ]
}
```

## Development

### Setup

```bash
npm install
```

### Build

```bash
npm run package
```

### Test

```bash
npm test
```

### Format and Lint

```bash
npm run format:write
npm run lint
```

## License

MIT
