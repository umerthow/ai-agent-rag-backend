#!/bin/bash

# Enhanced KV Namespace Creation Script
# This script creates KV namespaces for all environments

set -e  # Exit on any error

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Function to print colored output
print_status() {
    echo -e "${BLUE}[INFO]${NC} $1"
}

print_success() {
    echo -e "${GREEN}[SUCCESS]${NC} $1"
}

print_warning() {
    echo -e "${YELLOW}[WARNING]${NC} $1"
}

print_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

# Function to create KV namespace
create_kv_namespace() {
    local namespace_name=$1
    local env_suffix=$2
    
    print_status "Creating KV namespace: ${namespace_name}${env_suffix}"
    
    # Create the namespace and capture the output
    local output=$(npx wrangler kv:namespace create "${namespace_name}${env_suffix}" 2>&1)
    
    if [[ $output == *"error"* ]] || [[ $output == *"Error"* ]]; then
        print_error "Failed to create ${namespace_name}${env_suffix}: $output"
        return 1
    fi
    
    # Extract the ID from the output
    local kv_id=$(echo "$output" | grep -o 'id = "[^"]*"' | sed 's/id = "\(.*\)"/\1/')
    
    if [ -z "$kv_id" ]; then
        print_error "Could not extract KV namespace ID for ${namespace_name}${env_suffix}"
        return 1
    fi
    
    print_success "Created ${namespace_name}${env_suffix} with ID: $kv_id"
    echo "$kv_id"
}

# Function to create preview namespace
create_preview_namespace() {
    local namespace_name=$1
    
    print_status "Creating preview KV namespace: ${namespace_name}"
    
    # Create the preview namespace
    local output=$(npx wrangler kv:namespace create "${namespace_name}" --preview 2>&1)
    
    if [[ $output == *"error"* ]] || [[ $output == *"Error"* ]]; then
        print_error "Failed to create preview ${namespace_name}: $output"
        return 1
    fi
    
    # Extract the ID from the output
    local preview_id=$(echo "$output" | grep -o 'preview_id = "[^"]*"' | sed 's/preview_id = "\(.*\)"/\1/')
    
    if [ -z "$preview_id" ]; then
        print_error "Could not extract preview KV namespace ID for ${namespace_name}"
        return 1
    fi
    
    print_success "Created preview ${namespace_name} with ID: $preview_id"
    echo "$preview_id"
}

print_status "Starting KV namespace creation..."
echo ""

# Check if wrangler is installed
if ! command -v npx &> /dev/null; then
    print_error "npx is not installed. Please install Node.js and npm first."
    exit 1
fi

# Create KV namespaces for different environments
declare -A KV_IDS
declare -A PREVIEW_IDS

# KV namespaces to create
NAMESPACES=(
    "TOKEN_CACHE"
    "USER_SESSIONS" 
    "RATE_LIMITS"
    "OAUTH_STATES"
)

# Environment suffixes
ENVIRONMENTS=(
    ""          # Development (no suffix)
    "-staging"  # Staging
    "-production" # Production
)

print_status "Creating KV namespaces for all environments..."
echo ""

# Create namespaces for each environment
for namespace in "${NAMESPACES[@]}"; do
    print_status "Creating namespaces for: $namespace"
    
    for env_suffix in "${ENVIRONMENTS[@]}"; do
        if [ -z "$env_suffix" ]; then
            env_name="development"
        else
            env_name=${env_suffix#-}  # Remove leading dash
        fi
        
        # Create main namespace
        kv_id=$(create_kv_namespace "$namespace" "$env_suffix")
        if [ $? -eq 0 ]; then
            KV_IDS["${namespace}${env_suffix}"]=$kv_id
        fi
        
        # Create preview namespace only for development
        if [ -z "$env_suffix" ]; then
            preview_id=$(create_preview_namespace "$namespace")
            if [ $? -eq 0 ]; then
                PREVIEW_IDS["$namespace"]=$preview_id
            fi
        fi
    done
    echo ""
done

# Generate wrangler.toml configuration
print_status "Generating wrangler.toml KV configuration..."

cat > kv-config.toml << EOF
# KV Namespaces Configuration
# Copy these sections into your wrangler.toml file

# Development KV Namespaces
[[kv_namespaces]]
binding = "TOKEN_CACHE"
id = "${KV_IDS["TOKEN_CACHE"]}"
preview_id = "${PREVIEW_IDS["TOKEN_CACHE"]}"

[[kv_namespaces]]
binding = "USER_SESSIONS"
id = "${KV_IDS["USER_SESSIONS"]}"
preview_id = "${PREVIEW_IDS["USER_SESSIONS"]}"

[[kv_namespaces]]
binding = "RATE_LIMITS"
id = "${KV_IDS["RATE_LIMITS"]}"
preview_id = "${PREVIEW_IDS["RATE_LIMITS"]}"

[[kv_namespaces]]
binding = "OAUTH_STATES"
id = "${KV_IDS["OAUTH_STATES"]}"
preview_id = "${PREVIEW_IDS["OAUTH_STATES"]}"

# Staging Environment
[env.staging]
name = "moneyflap-stablecoin-service-staging"
vars = { 
  ENV = "staging",
  ENVIRONMENT = "staging",
  LOG_LEVEL = "debug"
}

[[env.staging.kv_namespaces]]
binding = "TOKEN_CACHE"
id = "${KV_IDS["TOKEN_CACHE-staging"]}"

[[env.staging.kv_namespaces]]
binding = "USER_SESSIONS"
id = "${KV_IDS["USER_SESSIONS-staging"]}"

[[env.staging.kv_namespaces]]
binding = "RATE_LIMITS"
id = "${KV_IDS["RATE_LIMITS-staging"]}"

[[env.staging.kv_namespaces]]
binding = "OAUTH_STATES"
id = "${KV_IDS["OAUTH_STATES-staging"]}"

# Production Environment
[env.production]
name = "moneyflap-stablecoin-service-production"
vars = { 
  ENV = "production",
  ENVIRONMENT = "production",
  LOG_LEVEL = "info"
}

[[env.production.kv_namespaces]]
binding = "TOKEN_CACHE"
id = "${KV_IDS["TOKEN_CACHE-production"]}"

[[env.production.kv_namespaces]]
binding = "USER_SESSIONS"
id = "${KV_IDS["USER_SESSIONS-production"]}"

[[env.production.kv_namespaces]]
binding = "RATE_LIMITS"
id = "${KV_IDS["RATE_LIMITS-production"]}"

[[env.production.kv_namespaces]]
binding = "OAUTH_STATES"
id = "${KV_IDS["OAUTH_STATES-production"]}"
EOF

print_success "KV namespaces created successfully!"
print_success "Configuration saved to: kv-config.toml"
echo ""

print_status "Summary of created KV namespaces:"
echo ""

for key in "${!KV_IDS[@]}"; do
    echo "  $key: ${KV_IDS[$key]}"
done

echo ""

for key in "${!PREVIEW_IDS[@]}"; do
    echo "  $key (preview): ${PREVIEW_IDS[$key]}"
done

echo ""
print_warning "Next steps:"
echo "1. Copy the KV configuration from kv-config.toml into your wrangler.toml"
echo "2. Update your TypeScript types to include the new KV bindings"
echo "3. Test the KV namespaces with: npx wrangler kv:key list --binding=TOKEN_CACHE"
echo ""

print_status "KV namespace creation completed!"
