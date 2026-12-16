---
title: Why agents need a runtime
description: How one runtime can execute compositions of different models, tools and code across agents and clients.
---

A single agent can use one model to decide what to do, another to generate an artifact, and a third to judge the result. Models already differ in what they consume, what they produce and how long they run. We expect that variety to grow. Berry's premise is that the runtime will become the common layer for putting them to work together. It gives developers one way to compose operations while letting each model expose the capability that makes it useful.

## How different models compose

- **Live audio and text.** A voice model handles the audio stream and interruptions. It can pass a question to a text model and speak the answer. Only the voice model needs the microphone. Berry's audio-session package uses this arrangement.
- **Image generation and editing.** A text generator can produce several visual briefs and pass each one to a diffusion model. A classifier can route a follow-up request to the right operation. Generating a new concept takes a brief. Editing an existing image also takes the selected image as input. [Latent diffusion for image synthesis](https://arxiv.org/abs/2112.10752)
- **Planning in a simulated environment.** Given several candidate moves, a world model predicts a sequence of states for each one. A scoring routine ranks the sequences against the goal. After making a move, the agent can compare the next observation with the predicted state and revise its plan. [Planning with learned dynamics](https://danijar.com/project/planet/)

Those handoffs take different forms. A label selects a branch, an image becomes a reference for an edit, and live speech travels in both directions. Across all three, the runtime has to know who called each operation, what it may access, what it returned and which step is waiting for it. Each operation keeps the input, output and lifetime its job requires.

## How a harness gets tangled

It is easy to put the first agent in an HTTP handler. The handler prompts a model, runs its tools and streams a reply. Then a classifier introduces branches, a media job outlives the connection, and the user wants to come back to its result. The code often called the *agent harness* now contains three kinds of decisions. The agent chooses its next step, the server talks to the client, and something has to remember which work is still running. Keeping all three in the handler makes the next agent inherit the first one's choices just to reuse its execution machinery.

## What belongs in the runtime

In Berry, an **agent** is a composition of routines. A **routine** defines a piece of behavior the agent can invoke. The composition specifies how results flow between routines, which tools each can call and where code should branch, wait or stop. Berry has separate model settings for generation, classification and embedding. A Markdown routine can generate an answer or classify an input against a finite schema. A routine can use the configured default for its operation or name a particular provider and model. An author can try a different text generator on the next run while using the same classifier and branching code. [Routines](/routines) · [Models and tools](/models)

The **runtime** executes that composition using a small set of [runtime primitives](/overview#runtime-primitives). Each **session** is one run of the agent. Each **thread** is an addressable flow of work in that session, starting with a root **call**. A parent that invokes the same routine once per candidate creates a child call for each one, with its own ID and outcome. A **port** lets a call send or receive messages while it runs. The parent can follow progress from each candidate, wait for the outcomes and pass the selected result to the next routine. The runtime applies the same rules for permissions, limits, cancellation and recovery to each call. [Sessions](/sessions) · [Threads](/threads) · [Calls](/calls) · [Ports](/ports)

## What an agent server exposes

An **agent server** gives clients access to running agents. Suppose the runtime accepts a start request but the browser loses the reply. The browser can repeat the same request with its original ID. The server forwards it, and while the runtime retains the receipt, it returns the existing session ID. An application embedding Berry can make the same call without opening an HTTP port. Both rely on the runtime to decide which work was accepted. [Request identity](/sessions#request-identity) · [Session API](/sessions#frozen-runtime-contract)

## What a sandbox isolates

A **sandbox** limits what a process can access. An agent might use one to run an image conversion command. Once the runtime records the result, the host can release the sandbox while the session waits for the user to choose an image. If the process disappears before the result is recorded, a fresh sandbox gives the agent somewhere to run a command. The original call's receipt is where recovery starts. [Sandboxes](/sandboxes) · [Call recovery](/troubleshooting#when-an-external-action-might-already-have-happened)

## Why build on this layer

Parts of this separation are already visible. Anthropic moved the session log outside its harness so a replacement harness could pick up the work. LangGraph supplies checkpoints for resuming a thread. Both make an execution capability reusable across agents. [Anthropic's Managed Agents design](https://www.anthropic.com/research/managed-agents) · [LangGraph persistence](https://docs.langchain.com/oss/python/langgraph/persistence)

We expect agent systems to converge on runtimes because each new model capability creates more ways to combine the capabilities that already exist. Consider adding an image model. An adapter implements the provider's protocol once. One composition can invoke the image model from a voice interface. Another can call the same operation for every brief in a batch. Each composition decides when to call the model and what to do with its result. Both inherit the runtime's rules for tracking the call, waiting for it and recovering its outcome. As the choice of models grows, that shared execution layer becomes more valuable.
