#!/bin/bash

# Enhanced Deployment Script for AI Agent RAG Backend
# Based on production-grade Cloudflare Workers deployment patterns

set -e  # Exit on any error

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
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

print_header() {
    echo -e "${CYAN}============================================${NC}"
    echo -e "${CYAN} $1${NC}"
    echo -e "${CYAN}============================================${NC}"
}

# Default values
ENVIRONMENT="staging"
SECRETS_FILE=""
SKIP_BUILD=false
SKIP_SECRETS=false
DRY_RUN=false

# Function to show usage
show_usage() {
    echo "Usage: $0 [OPTIONS]"
    echo ""
    echo "Options:"
    echo "  -e, --env ENVIRONMENT     Target environment (development|staging|production) [default: staging]"
    echo "  -s, --secrets FILE        Environment secrets file (e.g., .env.staging)"
    echo "  --skip-build             Skip the build step"
    echo "  --skip-secrets           Skip secrets import"
    echo "  --dry-run                Show what would be deployed without actually deploying"
    echo "  -h, --help               Show this help message"
    echo ""
    echo "Examples:"
    echo "  $0 -e staging -s .env.staging"
    echo "  $0 -e production -s .env.production"
    echo "  $0 --dry-run -e staging"
}

# Parse command line arguments
while [[ $# -gt 0 ]]; do
    case $1 in
        -e|--env)
            ENVIRONMENT="$2"
            shift 2
            ;;
        -s|--secrets)
            SECRETS_FILE="$2"
            shift 2
            ;;
        --skip-build)
            SKIP_BUILD=true
            shift
            ;;
        --skip-secrets)
            SKIP_SECRETS=true
            shift
            ;;
        --dry-run)
            DRY_RUN=true
            shift
            ;;
        -h|--help)
            show_usage
            exit 0
            ;;
        *)
            print_error "Unknown option: $1"
            show_usage
            exit 1
            ;;
    esac
done

# Validate environment
if [[ ! "$ENVIRONMENT" =~ ^(development|staging|production)$ ]]; then
    print_error "Invalid environment: $ENVIRONMENT"
    print_error "Must be one of: development, staging, production"
    exit 1
fi

# Set default secrets file if not provided
if [[ -z "$SECRETS_FILE" && "$SKIP_SECRETS" == false ]]; then
    SECRETS_FILE=".env.${ENVIRONMENT}"
fi

print_header "AI Agent RAG Backend Deployment"
echo "Environment: $ENVIRONMENT"
echo "Secrets file: ${SECRETS_FILE:-"None (skipped)"}"
echo "Skip build: $SKIP_BUILD"
echo "Skip secrets: $SKIP_SECRETS"
echo "Dry run: $DRY_RUN"
echo ""

# Check if we're in the correct directory
if [[ ! -f "wrangler.toml" ]]; then
    print_error "wrangler.toml not found. Please run this script from the project root."
    exit 1
fi

# Check if secrets file exists (if not skipping secrets)
if [[ "$SKIP_SECRETS" == false && ! -f "$SECRETS_FILE" ]]; then
    print_error "Secrets file not found: $SECRETS_FILE"
    print_warning "Create the file or use --skip-secrets to skip secrets import"
    exit 1
fi

# Function to import secrets
import_secrets() {
    if [[ "$SKIP_SECRETS" == true ]]; then
        print_warning "Skipping secrets import as requested"
        return 0
    fi

    print_status "Importing secrets from $SECRETS_FILE..."
    
    if [[ "$DRY_RUN" == true ]]; then
        print_warning "[DRY RUN] Would import secrets from: $SECRETS_FILE"
        return 0
    fi

    # Read the secrets file and import each secret
    local secret_count=0
    while IFS='=' read -r key value; do
        # Skip empty lines and comments
        [[ -z "$key" || "$key" =~ ^[[:space:]]*# ]] && continue
        
        # Remove leading/trailing whitespace
        key=$(echo "$key" | xargs)
        value=$(echo "$value" | xargs)
        
        # Remove quotes if present
        value=$(echo "$value" | sed 's/^"//;s/"$//')
        
        if [[ -n "$key" && -n "$value" ]]; then
            print_status "Importing secret: $key"
            echo "$value" | npx wrangler secret put "$key" --env "$ENVIRONMENT"
            ((secret_count++))
        fi
    done < "$SECRETS_FILE"
    
    print_success "Imported $secret_count secrets successfully"
}

# Function to run pre-deployment checks
pre_deployment_checks() {
    print_status "Running pre-deployment checks..."
    
    # Check if wrangler is installed
    if ! command -v npx &> /dev/null; then
        print_error "npx is not installed. Please install Node.js and npm first."
        exit 1
    fi
    
    # Check if user is logged in to Cloudflare
    if ! npx wrangler whoami &> /dev/null; then
        print_error "Not logged in to Cloudflare. Please run: npx wrangler login"
        exit 1
    fi
    
    # Validate wrangler.toml syntax
    if ! npx wrangler validate &> /dev/null; then
        print_error "wrangler.toml validation failed"
        npx wrangler validate
        exit 1
    fi
    
    print_success "Pre-deployment checks passed"
}

# Function to build the project
build_project() {
    if [[ "$SKIP_BUILD" == true ]]; then
        print_warning "Skipping build as requested"
        return 0
    fi

    print_status "Building the project..."
    
    if [[ "$DRY_RUN" == true ]]; then
        print_warning "[DRY RUN] Would run: npm run build"
        return 0
    fi
    
    if ! npm run build; then
        print_error "Build failed"
        exit 1
    fi
    
    print_success "Build completed successfully"
}

# Function to deploy the worker
deploy_worker() {
    print_status "Deploying to $ENVIRONMENT environment..."
    
    if [[ "$DRY_RUN" == true ]]; then
        print_warning "[DRY RUN] Would run: npx wrangler deploy --env $ENVIRONMENT"
        return 0
    fi
    
    if ! npx wrangler deploy --env "$ENVIRONMENT"; then
        print_error "Deployment failed"
        exit 1
    fi
    
    print_success "Deployment completed successfully"
}

# Function to run post-deployment checks
post_deployment_checks() {
    if [[ "$DRY_RUN" == true ]]; then
        print_warning "[DRY RUN] Would run post-deployment health checks"
        return 0
    fi

    print_status "Running post-deployment checks..."
    
    # Get the worker URL
    local worker_name="ai-agent-rag-backend"
    if [[ "$ENVIRONMENT" != "production" ]]; then
        worker_name="ai-agent-rag-backend-${ENVIRONMENT}"
    fi
    
    local worker_url="https://${worker_name}.your-subdomain.workers.dev"
    
    print_status "Testing deployment at: $worker_url"
    
    # Basic health check (you can customize this)
    if curl -f -s "${worker_url}/health" > /dev/null 2>&1; then
        print_success "Health check passed"
    else
        print_warning "Health check failed or /health endpoint not available"
    fi
}

# Main deployment flow
main() {
    print_header "Starting Deployment Process"
    
    # Run all deployment steps
    pre_deployment_checks
    import_secrets
    build_project
    deploy_worker
    post_deployment_checks
    
    print_header "Deployment Summary"
    print_success "✅ Deployment to $ENVIRONMENT completed successfully!"
    
    if [[ "$ENVIRONMENT" == "staging" ]]; then
        echo ""
        print_status "Staging URL: https://ai-agent-rag-backend-staging.your-subdomain.workers.dev"
        print_status "You can now test your staging deployment"
    elif [[ "$ENVIRONMENT" == "production" ]]; then
        echo ""
        print_status "Production URL: https://ai-agent-rag-backend.your-subdomain.workers.dev"
        print_warning "🚨 Production deployment completed. Monitor for any issues."
    fi
    
    echo ""
    print_status "Next steps:"
    echo "1. Test the deployed endpoints"
    echo "2. Monitor logs: npx wrangler tail --env $ENVIRONMENT"
    echo "3. Check metrics in Cloudflare dashboard"
}

# Run the main function
main
