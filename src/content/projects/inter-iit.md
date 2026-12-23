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

## The problem

Computer voices still stumble on the way people in India actually speak. For the RIME problem statement at Inter IIT Tech Meet 15.0 we worked on four connected gaps.

First, there is too little clean speech data. For a language like Maithili, public recordings are noisy, and many clips labelled Maithili are actually Hindi. Second, copying a person's voice into another language tends to lose the correct pronunciation, the speaker's own sound, or the emotion, and fixing one often hurts another. Third, replies that mix Hindi or Tamil with English are read badly: Hindi words are said as English, amounts are read digit by digit, and names are mispronounced. Fourth, checking quality is slow, and automatic checkers built mostly on non-Indian speech miss small differences such as पल (pal, a moment) versus फल (phal, a fruit).

## The approach

We treated these as one pipeline with a part for each gap, judged each part against a baseline, and reported every result with its limits, including targets we missed.

For data we used filtering only, starting from 218,000 short clips. For the voice we kept a strong multilingual text-to-speech model frozen and added small per-language adapters, plus a separate step that restores the speaker's identity. For mixed-language text we trained a front end that rewrites each reply into text the voice can pronounce correctly. For quality checking we trained a judge on public listener preference votes rather than absolute scores, because listeners mostly agree on which of two clips is better.

## What we built

The system has four parts. Our main part was the voice: from a short recording of anyone, it speaks Hindi, Tamil, English or Maithili in that person's voice. A router picks the pronunciation adapter for each sentence, a voice-conversion step keeps the speaker's sound, and a mood control (whisper, happy, sad, angry) can be turned up or down without extra training.

![Block diagram of the voice system](/projects/inter-iit/fig-1.webp "The voice system: a language router and adapters sit on a frozen text-to-speech model, with voice conversion producing the final speech.")

The second part reads code-mixed replies. A cleanup step comes first, then a tagger marks the language of every word and the spans that contain facts. Three trained readers work side by side: one writes amounts, dates, times and IDs the way a bilingual speaker would say them, one rewrites other words in the script the voice pronounces best, and one handles names. A verifier checks each reading against its source.

![Pipeline diagram of the text normaliser](/projects/inter-iit/fig-2.webp "The code-mixed text normaliser, from cleanup and tagging through the readers to a code verifier.")

The last part is a judge. It scores a clip for naturalness, pronunciation and speaker similarity using frozen speech models and a simple ranker.

![Diagram of the quality judge](/projects/inter-iit/fig-4.webp "The quality judge: frozen speech models turn a clip, its text and a reference voice into scores.")

## Results

The data filter kept 47,484 clean Maithili clips, about 86 hours. In our own blind audit, 90.4% of its pairs were judged correct against 64.0% for the baseline recipe, though a voice trained on our data was not measurably better.

For the voice, character error rate fell from 82.1% for the required comparison system to 7.70% on 75 end-term items, and speaker similarity rose from 0.70 to 0.81. Stronger moods blur words and voice, and surprise and fear are not yet reliable.

The reader got 96.0% (Hindi-English) and 95.2% (Tamil-English) of facts and names right on held-out test replies, against 70.5% and 52.2% for sarvam-m, a model about seven times larger. It was also faster (median 0.91 s against 1.59 s per reply), and blind native listeners preferred our audio in 43 of 50 replies. The Tamil "zha" sound still slips at times.

![Bar chart of percent correct on the test slice](/projects/inter-iit/fig-3.webp "Percent correct on the test slice: the joint system scores 96.0, 95.2, 95.7 and 99.0 across Hindi and Tamil facts and mixed reading.")

The judge picked the clip people preferred 63% of the time in Hindi and 75% in Tamil, against 53% and 50% for UTMOSv2, a widely used predictor, but it is weaker than that baseline on Tamil pronunciation (.484 against .616). The project earned a gold medal at Inter IIT Tech Meet 15.0.

## What I learned

Results mean little without the comparison and the limits beside them: our cleaner data won the audit but did not make the voice measurably better, and we said so. A smaller model trained for one narrow job beat a much larger general one, and the judge improved by learning from pairwise preferences. Open items from the report are the weaker Tamil pronunciation score in the judge, unreliable surprise and fear in the voice, and the Tamil "zha" sound. The full report and demo video are linked above.

## The team

I worked with a wonderful team of people who encouraged me throughout the project and made me a better problem solver along the way. Together we put in the hours it took to bring home the gold.
