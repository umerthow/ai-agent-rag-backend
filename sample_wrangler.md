name = "moneyflap-stablecoin-service"
main = "src/index.ts"
compatibility_date = "2024-09-23"
compatibility_flags = ["nodejs_compat"]

# Add your Cloudflare account ID here
account_id = "a202992b8256e1407dce66d13ec6e853"

# Logging configuration
[observability]
enabled = true

# Development environment
[env.development]
name = "moneyflap-stablecoin-service-dev"
vars = { ENV = "development" }

# Enhanced logging for development
[env.development.observability]
enabled = true

# Development cron triggers (temporarily disabled for cleanup)
# [env.development.triggers]
# crons = [
#   "*/5 * * * *",   # Every 5 minutes - KYC worker task
#   "0 * * * *",     # Every hour - monitor active transactions  
#   "0 */2 * * *"    # Every 2 hours - cleanup expired transactions
# ]

# Staging environment
[env.staging]
name = "moneyflap-stablecoin-service-staging"
vars = { ENV = "staging" }

# Enhanced logging for staging
[env.staging.observability]
enabled = true

# Staging cron triggers
[env.staging.triggers]
crons = [
  "*/5 * * * *",   # Every 5 minutes - KYC worker task
  "0 * * * *",     # Every hour - monitor active transactions  
  "0 */2 * * *"    # Every 2 hours - cleanup expired transactions
]

# Production environment  
[env.production]
name = "moneyflap-stablecoin-service-prod"
vars = { ENV = "production" }

# Production logging (can be disabled or reduced)
[env.production.observability]
enabled = true

# Production cron triggers (temporarily disabled for cleanup)
# [env.production.triggers]
# crons = [
#   "*/5 * * * *",   # Every 5 minutes - KYC worker task
#   "0 * * * *",     # Every hour - monitor active transactions  
#   "0 */2 * * *"    # Every 2 hours - cleanup expired transactions
# ]

# Cron triggers for scheduled tasks (temporarily disabled for cleanup)
# [triggers]
# crons = [
#   "*/5 * * * *",   # Every 5 minutes - KYC worker task
#   "0 * * * *",     # Every hour - monitor active transactions  
#   "0 */2 * * *"    # Every 2 hours - cleanup expired transactions
# ]

# Queue configuration for message publishing
[[queues.producers]]
queue = "main-queue"
binding = "MAIN_QUEUE"

[[queues.producers]]
queue = "notification-queue"
binding = "NOTIFICATION_QUEUE"

[[queues.producers]]
queue = "webhook-queue"
binding = "WEBHOOK_QUEUE"

[[queues.producers]]
queue = "transaction-queue"
binding = "TRANSACTION_QUEUE"

[[queues.producers]]
queue = "moneyflap-users-register"
binding = "USERS_REGISTER_QUEUE"

# Development environment queues
[env.development.queues]
producers = [
  { queue = "main-queue-dev", binding = "MAIN_QUEUE" },
  { queue = "notification-queue-dev", binding = "NOTIFICATION_QUEUE" },
  { queue = "webhook-queue-dev", binding = "WEBHOOK_QUEUE" },
  { queue = "transaction-queue-dev", binding = "TRANSACTION_QUEUE" },
  { queue = "moneyflap-users-register-dev", binding = "USERS_REGISTER_QUEUE" }
]
consumers = [
  { queue = "moneyflap-users-register-dev", max_batch_size = 10, max_batch_timeout = 30 },
  { queue = "transaction-queue-dev", max_batch_size = 5, max_batch_timeout = 60 }
]

# Staging environment queues
[env.staging.queues]
producers = [
  { queue = "main-queue-staging", binding = "MAIN_QUEUE" },
  { queue = "notification-queue-staging", binding = "NOTIFICATION_QUEUE" },
  { queue = "webhook-queue-staging", binding = "WEBHOOK_QUEUE" },
  { queue = "transaction-queue-staging", binding = "TRANSACTION_QUEUE" },
  { queue = "moneyflap-users-register-staging", binding = "USERS_REGISTER_QUEUE" }
]
consumers = [
  { queue = "moneyflap-users-register-staging", max_batch_size = 10, max_batch_timeout = 30 },
  { queue = "transaction-queue-staging", max_batch_size = 5, max_batch_timeout = 60 }
]

# Production environment queues
[env.production.queues]
producers = [
  { queue = "main-queue-prod", binding = "MAIN_QUEUE" },
  { queue = "notification-queue-prod", binding = "NOTIFICATION_QUEUE" },
  { queue = "webhook-queue-prod", binding = "WEBHOOK_QUEUE" },
  { queue = "transaction-queue-prod", binding = "TRANSACTION_QUEUE" },
  { queue = "moneyflap-users-register-prod", binding = "USERS_REGISTER_QUEUE" }
]
consumers = [
  { queue = "moneyflap-users-register-prod", max_batch_size = 10, max_batch_timeout = 30 },
  { queue = "transaction-queue-prod", max_batch_size = 5, max_batch_timeout = 60 }
]
