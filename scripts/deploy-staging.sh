#!/bin/bash

# Enhanced Deployment Script for Staging
# This script imports secrets from .env.staging and deploys to staging environment

set -e  # Exit on any error

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
PURPLE='\033[0;35m'
CYAN='\033[0;36m'
NC='\033[0m' # No Color

# Configuration
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$PROJECT_ROOT/.env.staging"
WRANGLER_ENV="staging"
WORKER_NAME="moneyflap-stablecoin-service-staging"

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

print_step() {
    echo -e "${PURPLE}[STEP]${NC} $1"
}

# Function to check if required tools are installed
check_dependencies() {
    print_step "Checking dependencies..."
    
    if ! command -v wrangler &> /dev/null; then
        print_error "Wrangler CLI is not installed. Please install it with: npm install -g wrangler"
        exit 1
    fi
    
    if ! command -v node &> /dev/null; then
        print_error "Node.js is not installed. Please install Node.js"
        exit 1
    fi
    
    if ! command -v npm &> /dev/null; then
        print_error "npm is not installed. Please install npm"
        exit 1
    fi
    
    print_success "All dependencies are installed"
}

# Function to validate environment file
validate_env_file() {
    print_step "Validating .env.staging file..."
    
    if [[ ! -f "$ENV_FILE" ]]; then
        print_error ".env.staging file not found at: $ENV_FILE"
        exit 1
    fi
    
    # Check for required variables
    local required_vars=(
        "DATABASE_URL"
        "SUPABASE_URL"
        "SUPABASE_SERVICE_KEY"
        "GOOGLE_CLIENT_ID"
        "GOOGLE_CLIENT_SECRET"
        "JWT_SECRET"
        "ENCRYPTION_KEY"
        "OPENAI_API_KEY"
    )
    
    local missing_vars=()
    
    for var in "${required_vars[@]}"; do
        if ! grep -q "^${var}=" "$ENV_FILE"; then
            missing_vars+=("$var")
        fi
    done
    
    if [[ ${#missing_vars[@]} -gt 0 ]]; then
        print_error "Missing required environment variables in .env.staging:"
        for var in "${missing_vars[@]}"; do
            echo "  - $var"
        done
        exit 1
    fi
    
    print_success ".env.staging file is valid"
}

# Function to authenticate with Cloudflare
authenticate_wrangler() {
    print_step "Checking Wrangler authentication..."
    
    if ! wrangler whoami &> /dev/null; then
        print_warning "Not authenticated with Wrangler. Please login:"
        wrangler login
    else
        print_success "Already authenticated with Wrangler"
    fi
}

# Function to build the project
build_project() {
    print_step "Building the project..."
    
    cd "$PROJECT_ROOT"
    
    # Install dependencies if needed
    if [[ ! -d "node_modules" ]]; then
        print_status "Installing dependencies..."
        npm install
    fi
    
    # Run TypeScript build
    print_status "Running TypeScript build..."
    npm run build
    
    print_success "Project built successfully"
}

# Function to import secrets from .env.staging
import_secrets() {
    print_step "Importing secrets from .env.staging to Cloudflare Workers..."
    
    cd "$PROJECT_ROOT"
    
    # Read .env.staging and extract variables
    local secrets_imported=0
    local secrets_failed=0
    
    print_status "Processing environment variables..."
    
    while IFS= read -r line; do
        # Skip empty lines and comments
        [[ -z "$line" || "$line" =~ ^[[:space:]]*# ]] && continue
        
        # Extract variable name and value
        if [[ "$line" =~ ^([A-Z_][A-Z0-9_]*)=(.*)$ ]]; then
            local var_name="${BASH_REMATCH[1]}"
            local var_value="${BASH_REMATCH[2]}"
            
            # Remove quotes if present
            var_value=$(echo "$var_value" | sed 's/^"//;s/"$//')
            
            print_status "Setting secret: $var_name"
            
            # Use wrangler secret put for each variable
            if echo "$var_value" | wrangler secret put "$var_name" --env staging; then
                ((secrets_imported++))
            else
                print_error "Failed to set secret: $var_name"
                ((secrets_failed++))
            fi
        fi
    done < "$ENV_FILE"
    
    if [[ $secrets_failed -gt 0 ]]; then
        print_error "Failed to import $secrets_failed secrets"
        exit 1
    fi
    
    print_success "Successfully imported $secrets_imported secrets to staging environment"
}

# Function to deploy to staging
deploy_to_staging() {
    print_step "Deploying to staging environment..."
    
    cd "$PROJECT_ROOT"
    
    # Deploy using wrangler
    if wrangler deploy --env staging; then
        print_success "Deployment to staging completed successfully!"
    else
        print_error "Deployment failed!"
        exit 1
    fi
}

# Function to verify deployment
verify_deployment() {
    print_step "Verifying deployment..."
    
    # Get the worker URL
    local worker_url=$(wrangler list --env staging | grep "$WORKER_NAME" | awk '{print $3}' || echo "")
    
    if [[ -n "$worker_url" ]]; then
        print_success "Worker deployed at: $worker_url"
        
        # Test health endpoint
        print_status "Testing health endpoint..."
        if curl -s -f "$worker_url/health" > /dev/null; then
            print_success "Health check passed!"
        else
            print_warning "Health check failed - this might be expected if no health endpoint exists"
        fi
    else
        print_warning "Could not determine worker URL"
    fi
}

# Function to show deployment summary
show_summary() {
    print_step "Deployment Summary"
    echo
    echo -e "${CYAN}🚀 Staging Deployment Complete!${NC}"
    echo
    echo "Environment: staging"
    echo "Worker Name: $WORKER_NAME"
    echo "Secrets Imported: ✅"
    echo "Build Status: ✅"
    echo "Deploy Status: ✅"
    echo
    echo -e "${YELLOW}Next Steps:${NC}"
    echo "1. Test your staging endpoints"
    echo "2. Verify OAuth flows work correctly"
    echo "3. Check database connections"
    echo "4. Monitor worker logs with: wrangler tail --env staging"
    echo
    echo -e "${CYAN}Useful Commands:${NC}"
    echo "• View logs: wrangler tail --env staging"
    echo "• Check status: wrangler list --env staging"
    echo "• Update secrets: ./scripts/deploy-staging.sh --secrets-only"
    echo
}

# Function to show help
show_help() {
    echo "AI Agent RAG Backend - Enhanced Staging Deployment Script"
    echo
    echo "Usage: $0 [OPTIONS]"
    echo
    echo "Options:"
    echo "  --help              Show this help message"
    echo "  --secrets-only      Only import secrets, skip build and deploy"
    echo "  --skip-secrets      Skip secrets import, only build and deploy"
    echo "  --skip-build        Skip build step"
    echo "  --verify-only       Only verify existing deployment"
    echo
    echo "Examples:"
    echo "  $0                           # Full deployment (default)"
    echo "  $0 --secrets-only            # Update secrets only"
    echo "  $0 --skip-secrets            # Deploy without updating secrets"
    echo "  $0 --skip-build              # Deploy without rebuilding"
    echo
}

# Main execution function
main() {
    local skip_secrets=false
    local secrets_only=false
    local skip_build=false
    local verify_only=false
    
    # Parse command line arguments
    while [[ $# -gt 0 ]]; do
        case $1 in
            --help)
                show_help
                exit 0
                ;;
            --secrets-only)
                secrets_only=true
                shift
                ;;
            --skip-secrets)
                skip_secrets=true
                shift
                ;;
            --skip-build)
                skip_build=true
                shift
                ;;
            --verify-only)
                verify_only=true
                shift
                ;;
            *)
                print_error "Unknown option: $1"
                show_help
                exit 1
                ;;
        esac
    done
    
    # Show header
    echo -e "${CYAN}"
    echo "=============================================="
    echo "  AI Agent RAG Backend - Staging Deployment  "
    echo "=============================================="
    echo -e "${NC}"
    
    # Execute deployment steps based on options
    if [[ "$verify_only" == true ]]; then
        verify_deployment
        exit 0
    fi
    
    check_dependencies
    validate_env_file
    authenticate_wrangler
    
    if [[ "$secrets_only" == true ]]; then
        import_secrets
        print_success "Secrets import completed!"
        exit 0
    fi
    
    if [[ "$skip_build" == false ]]; then
        build_project
    fi
    
    if [[ "$skip_secrets" == false ]]; then
        import_secrets
    fi
    
    deploy_to_staging
    verify_deployment
    show_summary
}

# Handle script interruption
trap 'print_error "Script interrupted"; exit 1' INT TERM

# Run main function with all arguments
main "$@"
