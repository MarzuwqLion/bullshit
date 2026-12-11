# Bullshit — Hybrid Fact-Checking MVP

A resilient multi-agent fact-checking MVP that ingests raw text or screenshots, extracts atomic factual claims, retrieves verifiable web evidence via Tavily, scores truth probabilities with TypeSafe Jev (`jev-latest`), and outputs strict Pydantic-validated JSON reports rendered in a React/Vite UI.

## Architecture

1. **Decoupled Ingestion (`backend/app/ingestion/extractor.py`)**
   - Raw text normalization or GPT-4o Vision screenshot extraction that strips UI chrome and layout noise before verification begins.
2. **Deterministic 4-Node LangGraph Pipeline (`backend/app/graph/workflow.py`)**
   - `atomize_claims`: GPT-4o splits content into atomic claims, then a fast TypeSafe Jev `Noul` checkability filter drops non-factual opinions before spending search queries.
   - `retrieve_evidence`: Concurrent Tavily advanced web search per claim with exact URL capture and optional trusted-domain configuration.
   - `evaluate_claims`: Parallel TypeSafe Jev query (`evidence_sufficient` Noul, `claim_truth` Noul, per-source `Choice` stance) + deterministic evidence-sufficiency & URL-grounding guardrails + GPT-4o concise reasoning.
   - `synthesize_report`: Deterministic tiered rating mapping (`VERIFIED`, `MOSTLY_TRUE`, `MIXED`, `MISLEADING`, `FALSE`, `UNVERIFIED`) into a validated `VerificationReport` JSON schema.

## Quick Start

### 1. Configure Environment

```bash
cp .env.example .env
# Fill in OPENAI_API_KEY, TAVILY_API_KEY, and TYPESAFE_API_KEY
```

### 2. Run Backend (FastAPI + LangGraph)

```bash
cd backend
python -m venv .venv
# Windows PowerShell:
.venv\Scripts\Activate.ps1
# macOS/Linux:
# source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

### 3. Run Frontend (React + Vite)

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173` in your browser.

### 4. Run Tests

```bash
cd backend
pytest
```
