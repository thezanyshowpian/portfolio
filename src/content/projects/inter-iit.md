---
order: 1
num: "01"
meta: "Inter IIT"
title: "Indic voice cloning & TTS (Inter IIT RIME)"
summary: "A four-part system for Indian-language speech: a data filter, multilingual voice cloning with pronunciation helpers and emotion control, a code-mixed text normaliser, and a learned quality judge."
result: "Gold medal · Inter IIT Tech Meet 15.0"
tags: ["tts", "voice cloning", "speech", "python"]
repo: "https://github.com/hao-re-marde/final_submission/tree/main"
report: "/projects/inter-iit/report.pdf"
demo: "https://drive.google.com/file/d/1c3vYhCtfwnFJP6ZjhVAWEmLeIddRWnV4/view"
highlights:
  - "Pronunciation errors fell from 82% (the required comparison system) to under 8%."
  - "Cloned voices sounded more like the real speaker: speaker similarity 0.81 vs 0.70."
  - "Text normaliser got 96 / 95 of facts and names right (Hindi-English / Tamil-English), against 70 / 52 for an AI model seven times larger."
  - "Quality judge picks the clip people preferred 63% (Hindi) and 75% (Tamil) of the time, against 53% and 50% for a widely used tool."
  - "Data filter kept 47,484 clean Maithili clips (about 86 hours): 9 in 10 correct, against 6 in 10 for the standard recipe."
gallery:
  - src: "/about.webp"
    alt: "Smiling team member posing in a red photo frame reading Inter IIT Tech Meet 15.0"
    width: 720
    height: 1280
  - src: "/projects/inter-iit/fig-1.webp"
    alt: "Block diagram of the voice system: language router, adapters and guidance added to a frozen text-to-speech model, with voice conversion options producing the speech output"
    width: 857
    height: 764
  - src: "/projects/inter-iit/fig-2.webp"
    alt: "Pipeline diagram of the code-mixed text normaliser: cleanup, tagger, fact reader, word converter and names modules, then a code verifier and the voice text"
    width: 826
    height: 401
  - src: "/projects/inter-iit/fig-3.webp"
    alt: "Bar chart of percent correct on the test slice for raw reply, sarvam-m, separate stages and the joint system across Hindi and Tamil facts and mixed reading; the joint system scores 96.0, 95.2, 95.7 and 99.0"
    width: 857
    height: 231
  - src: "/projects/inter-iit/fig-4.webp"
    alt: "Diagram of the quality judge: clip audio, text and reference voice go through frozen speech models to produce naturalness, pronunciation, predicted word and speaker similarity scores in a results file"
    width: 869
    height: 359
---
