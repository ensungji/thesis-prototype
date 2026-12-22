# Latency testing: RRL and test cases

Dec 11, 2026 · @Azureconnect

This doc holds the literature behind the latency targets and the test cases to run once the answer timing feature is built. It goes into the paper only after the tests are done and the adviser approves.

## Pass/fail criteria

The latency test is framed as the *time behaviour* sub-characteristic of performance efficiency in ISO/IEC 25010 \[5\]. There are two user-facing targets: dots up within 1 s of the teacher sending a word, and a verdict within 5 s of the learner finishing speaking.

| Metric | Formula | Pass criterion | Basis |
| --- | --- | --- | --- |
| Word to dots, median | C4 − C1 | 1,000 ms or less | About 1 s is the limit for keeping the user's flow of thought uninterrupted \[1\], \[2\] |
| Answer to verdict on the app, median | T10 − T4 | 5,000 ms or less | Voice-assistant latency should stay at about 5 s or less \[3\]; quality of experience drops above 4 s \[4\] |
| Answer to verdict, any single trial | T10 − T4 | 10,000 ms or less | About 10 s is the limit of user attention \[2\] |
| Groq transcription | T8 − T7 | Reported only, no pass/fail | Only vendor figures exist \[6\] |

Answer to verdict starts at T4, when the learner stops speaking, not at T1, the press. Voice-assistant studies measure from the end of the user's speech, and the speaking time itself depends on the learner. Press to verdict (T10 − T1) is still reported as the total.

## Related literature

The sources below support the targets, the test framework and why feedback speed matters. Each summary is a paraphrase for the RRL. Check page numbers against the originals before adding them to the paper.

| Source | Finding | Use in Braille D.O.T.S. |
| --- | --- | --- |
| [Miller, 1968](https://doi.org/10.1145/1476589.1476628) \[1\] | Set out human response-time expectations for computer conversations; this is the basis of later limits | Original source of the 1 s and 10 s limits |
| [Nielsen, 1993](https://www.nngroup.com/articles/response-times-3-important-limits/) \[2\] | 0.1 s feels instant, about 1 s keeps the flow of thought, about 10 s is the limit of attention | Word-to-dots target (1 s) and the hard upper limit for a verdict (10 s) |
| [Sogemeier et al., 2024](https://trid.trb.org/View/2754236) \[3\] | Experts in a driving simulator rated voice-assistant latencies; about 5 s or less kept them satisfied, and a 1.5 s delay rated best | Answer-to-verdict target (5 s) |
| [Maslych et al., 2025](https://arxiv.org/html/2507.22352v1) \[4\] | Delays of 1.5, 4.0 and 6.5 s were tested with LLM voice agents; quality of experience dropped above 4 s, and natural fillers improved perceived speed | Supports the 5 s target; supports the result sound and the live timer as feedback while waiting |
| ISO/IEC 25010:2023 \[5\] | Defines time behaviour as meeting response-time and throughput requirements under stated conditions | Framework for the latency test in Chapter 2 |
| [Groq speech-to-text documentation](https://console.groq.com/docs/speech-to-text) \[6\] | Lists whisper-large-v3 with a real-time speed factor of 189 | Describes the STT service; vendor data, so not used as a target |
| [Stivers et al., 2009](https://pubmed.ncbi.nlm.nih.gov/19553212/) \[7\] | Across 10 languages, gaps between conversational turns average about 200 ms, varying by less than 250 ms between languages | Background: people expect a fast answer to speech |
| Kulik and Kulik, 1988 \[8\] | Meta-analysis: immediate feedback helped more in applied classroom studies; delayed feedback helped more in some laboratory retention tasks | Background on feedback timing; cite as mixed evidence |
| Azevedo and Bernard, 1995 \[9\] | Meta-analysis of feedback in computer-based instruction | Background: computer-delivered feedback supports learning |
| [Wisniewski, Zierer and Hattie, 2020](https://doi.org/10.3389/fpsyg.2019.03087) \[10\] | Meta-analysis of 435 studies; the effect of feedback depends strongly on the information it carries | Background: the result tone carries correct, wrong or review information |

Don't claim that faster feedback improves learning in this study. The evidence on timing is mixed, and these tests measure system speed, not learning.

## Test cases

Fourteen test cases cover latency, button counts, the live timer, logging, data separation and safety. Following the adviser's Chapter 2 format, Result and Pass/Fail are left blank until the tests are run. LT-02 to LT-07 use Latency Test Mode with three recorded test words of different lengths (for example, 3, 5 and 7 letters), 30 trials per word.

| ID | Test | Procedure | Measured | Pass criterion | Result | Pass/Fail |
| --- | --- | --- | --- | --- | --- | --- |
| LT-01 | Clock sync | After boot, compare the device clock with server time 30 times across both devices | Clock offset and round trip | Every sync succeeds; uncertainty (round trip ÷ 2) is 100 ms or less in at least 90% of syncs |  |  |
| LT-02 | Word to dots, one device | Dots test: 30 trials × 3 words on one device, the other device off | C4 − C1, plus C3 − C2 and C4 − C3 | Median 1,000 ms or less |  |  |
| LT-03 | Word to dots, two devices | Same as LT-02 with both devices active | C4 − C1 | Median 1,000 ms or less |  |  |
| LT-04 | Answer to verdict, one device | Answer test: 30 trials × 3 recorded words on one device | T10 − T4, T11 − T4, T10 − T1 | Median T10 − T4 of 5,000 ms or less; no trial above 10,000 ms |  |  |
| LT-05 | Answer to verdict, two devices | Same as LT-04 with both devices answering in turn | T10 − T4 | Median 5,000 ms or less; no trial above 10,000 ms |  |  |
| LT-06 | Full loop | Full-loop test: 30 trials × 3 words (send word, dots up, answer, verdict) | Every step from C1 to T10 | Both LT-02 and LT-04 criteria met in the same run |  |  |
| LT-07 | Groq breakdown | From LT-04 to LT-06, compare Groq time with audio length | T8 − T7 against audio\_duration\_ms | Reported only: median, p90 and the share of answer-to-verdict time |  |  |
| LT-08 | Answer delivery under test | Count trials in LT-04 to LT-06 that end with no result | Trials with no verdict | 0 lost answers in 270 trials, or each loss logged with its cause |  |  |
| LT-09 | Button counts | Run a scripted sequence of NEXT, BACK and ANSWER presses on 20 words, including presses at the first and last parts | word\_button\_counts against the script | 100% match |  |  |
| LT-10 | Live timer | Press ANSWER 20 times during a real session | Timer shown on the answering learner's card | Timer appears and stops at the result 20 of 20 times; it shows on no other card |  |  |
| LT-11 | Admin logs | After LT-02 to LT-06, compare latency log rows with the trials | Log rows per trial | One log row per trial, using student codes only |  |  |
| LT-12 | Test data separation | After a test run, open learner analytics, reports and accuracy figures | Test rows in learner data | 0 test rows appear outside the Latency screen |  |  |
| LT-13 | Backward compatibility | Answer 10 words on a v7.9 device after the backend update | Grades and timing rows | All 10 graded normally; no errors |  |  |
| LT-14 | Telemetry failure | Block the device-telemetry function, then answer 10 words | Grades and learner experience | All 10 graded; failures appear only in system\_logs |  |  |

## Test conditions and data

Keep the setup fixed across a run, so the only thing that varies is the system.

- Same Wi-Fi router, the same phone and the same room for every run. Note the router model, the internet plan and the time of day.
- Devices placed at a fixed distance from the router, with RSSI recorded per trial.
- A 2 s gap between trials, dots cleared after each trial, and no more than 50 trials per run, with a cooldown between runs to limit coil heating.
- Firmware v8.0 on both devices, with the app and Edge Function versions recorded.
- The same three recorded test words for every run, recorded once on each device.

**Fields recorded per trial** (the raw data for Appendix E): trial number, test type, device, word, word length, audio\_duration\_ms, active\_devices, rssi\_dbm, every timestamp from C1 to T11, clock\_offset\_ms, clock\_rtt\_ms, the verdict, and firmware\_version.

**Statistics per metric and condition** (the results for Chapter 3): n, mean, median, 90th percentile, min, max and standard deviation. Report medians as the main figure, because network delays skew the mean upward.

Thirty trials per condition follows common practice for a stable median and spread; it isn't a value taken from the sources above.

## References

These numbers are local to this doc. Renumber them to follow the paper's reference list (currently ending at \[89\]) when they're added.

1. R. B. Miller, "Response time in man-computer conversational transactions," in *Proc. AFIPS Fall Joint Computer Conf.*, 1968, pp. 267–277, doi: [10.1145/1476589.1476628](https://doi.org/10.1145/1476589.1476628).
2. J. Nielsen, "Response times: The 3 important limits," Nielsen Norman Group, 1993. \[Online\]. Available: <https://www.nngroup.com/articles/response-times-3-important-limits/>
3. D. Sogemeier, Y. Forster, F. Naujoks, J. F. Krems, and A. Keinath, "The importance of timing: An expert evaluation on latencies for voice assistants," *Proc. Human Factors and Ergonomics Society Annual Meeting*, vol. 68, no. 1, pp. 1098–1100, 2024. \[Online\]. Available: <https://trid.trb.org/View/2754236>
4. M. Maslych *et al.*, "Mitigating response delays in free-form conversations with LLM-powered intelligent virtual agents," in *Proc. 7th ACM Conf. Conversational User Interfaces (CUI '25)*, Waterloo, ON, Canada, 2025, doi: 10.1145/3719160.3736636. \[Online\]. Available: <https://arxiv.org/html/2507.22352v1>
5. *Systems and software engineering — Systems and software Quality Requirements and Evaluation (SQuaRE) — Product quality model*, ISO/IEC 25010:2023, 2023.
6. Groq, "Speech to text," GroqDocs. \[Online\]. Available: <https://console.groq.com/docs/speech-to-text>
7. T. Stivers *et al.*, "Universals and cultural variation in turn-taking in conversation," *Proc. Natl. Acad. Sci. USA*, vol. 106, no. 26, pp. 10587–10592, 2009, doi: [10.1073/pnas.0903616106](https://doi.org/10.1073/pnas.0903616106).
8. J. A. Kulik and C.-L. C. Kulik, "Timing of feedback and verbal learning," *Review of Educational Research*, vol. 58, no. 1, pp. 79–97, 1988.
9. R. Azevedo and R. M. Bernard, "A meta-analysis of the effects of feedback in computer-based instruction," *J. Educational Computing Research*, vol. 13, no. 2, pp. 111–127, 1995.
10. B. Wisniewski, K. Zierer, and J. Hattie, "The power of feedback revisited: A meta-analysis of educational feedback research," *Frontiers in Psychology*, vol. 10, Art. no. 3087, 2020, doi: [10.3389/fpsyg.2019.03087](https://doi.org/10.3389/fpsyg.2019.03087).

Check before using in the paper: the volume and page numbers for \[1\], \[8\] and \[9\] were not checked against the publisher's page in this session.
