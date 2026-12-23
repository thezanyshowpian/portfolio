---
order: 3
num: "03"
meta: "club project"
title: "Neural World Model"
summary: "A playable game that exists only inside a diffusion world model (GameNGen/DIAMOND style)."
result: "Club project · work in progress"
tags: ["python", "diffusion", "world models"]
repo: "https://github.com/thezanyshowpian/neural-world-model"
highlights:
  - "Action-conditioned diffusion world model of Atari Enduro."
  - "Every frame is generated from the previous frames and the player's keypress, at interactive speed."
  - "Goal: stay coherent for a full minute of play with the model kept as small as possible."
  - "Current phase: building the gameplay dataset (64x64 RGB episodes, scoring and loading tools)."
---

## The problem

A video game normally runs on a game engine: code that holds the rules and draws every frame. A neural world model replaces that engine with a neural network. It looks at the last few frames and the player's keypress, and it generates the next frame itself. Play the game for long enough and you are no longer watching a game at all, only a network's picture of one.

This is hard because errors compound. Each generated frame becomes the input for the next, so small mistakes such as a car that vanishes or a counter that drifts can snowball until the scene falls apart. Our design follows the style of GameNGen and DIAMOND, which use diffusion models to generate frames. Our goal is a world model of the Atari game Enduro that stays coherent for a full minute of play while the model is kept as small as possible. To our knowledge, no playable neural world model of Enduro had been published as of December 2026, though our searches were not exhaustive.

## The approach

The project is a club effort, and we are working in numbered milestones. The first, M1, is the dataset, because a world model can only learn what its training data shows.

We chose Enduro, a racing game, over River Raid after comparing both. Enduro data is easy to collect: every episode lasts 3,328 steps (about 222 seconds) and runs through the same sequence of day, snow, dusk, night and fog, which makes for striking visual changes and a fair coherence test. Its risks are also clear. Night frames are mostly black, palette shifts can blur, and the perspective road needs consistent geometry.

Training and evaluation are planned on Kaggle's two T4 GPUs, with a demo on a MacBook Air M4. Speed benchmarks with placeholder networks, run before fixing a model size, showed that sizes up to 52 million parameters reach 15 frames per second at one to four denoising steps on both machines, so speed does not limit how large the model can be.

## What we built

So far the work is the foundation, and it lives in the public repository.

The recording tool plays Enduro through the Arcade Learning Environment with a fixed setup (frame skip of 4, no random repeated actions, nine actions) and saves each episode as a compressed file of 64 by 64 colour frames, actions, rewards and stage labels. It can record any scripted or learned policy as well as a human playing with the keyboard. A scoring tool then reports how many hours of data a folder holds, how the nine actions are spread, how much of each stage is covered, how many overtakes, crashes, braking and swerving events occur, and whether the model can tell actions apart. A loader turns episodes into training windows of past frames, the action and the next frame, with the test split made of whole episodes.

We also built scripted drivers as data sources and tuned their behaviour over several iterations, with different driving styles and a crash limit before recording more data.

## Results

There are no model results yet. The project is a work in progress and the model has not been trained, so nothing here claims that it works.

What exists is the dataset tooling, the tests for it and the research notes behind the choices. The one measured finding that shaped the design is the speed benchmark above. Event detectors in the dataset tools were validated against emulator ground truth, which also showed their limits: for example, the pixel-based crash detector was precise but missed many crashes, which is why the recorder stores extra emulator information when it is available.

## What I learned

The main takeaway so far is to make the data trustworthy before the model: fixed settings, measured event counts and a test split made of whole episodes. Next comes training the diffusion model on the collected episodes, then a one-minute coherence test using windows that start mid-race, so the hard stages (dusk, night and fog) are covered.
