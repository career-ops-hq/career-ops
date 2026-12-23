# Bring in what an AI assistant knows about you

If you have used ChatGPT, Gemini, Claude.ai or another assistant a lot, it may
know more about your projects, courses and side work than your CV says. This
prompt asks it to write that down as dated facts with evidence, so the `intake`
mode can propose them to you one by one. Nothing reaches `cv.md`,
`config/profile.yml` or `modes/_profile.md` without your confirmation.

## Before you paste

- **Turn on its memory.** Most assistants only see past chats when a memory or
  chat-history setting is on (often under personalisation or memory). Check it
  first: the answer is much richer with it on.
- **Use a new chat**, so the current conversation does not colour the answer.
- **Long answers come in parts.** Reply `continue` until it writes
  `END OF EXPORT`.

## After it answers

1. Save the whole answer, every part, as one `.md` or `.txt` file in
   `documents/ai-export/`, for example `documents/ai-export/chatgpt-2026-11.md`.
2. Ask your agent to run the `intake` mode. It treats each fact as a proposal,
   shows you its date, evidence and confidence, and writes only what you confirm.

An assistant can misremember or fill gaps even when told not to. Treat every
line as a lead to check, not a fact; that is why intake asks you about each one.

## The prompt

````text
I'm building a structured profile of myself for my job search: a base for
tailored CVs and for deciding which jobs fit me. You have talked
with me before, so I want you to write down everything you know or can
reasonably infer about me from our past conversations and any memory you have
of me.

Rules:
- Use only what comes from our past conversations or your saved memory of me.
  Do not guess to fill gaps and do not use general knowledge about people like
  me. If you don't know something, put it under "Unknown".
- Old information is still useful, but date it. I will correct anything that
  is outdated.
- Be specific: names of projects, technologies, numbers, dates, places.
- Prefer many small facts over a few long paragraphs. One fact per line.

## Part 0: What you can see

Before anything else, tell me honestly:
1. Whether you can access saved memories about me, past chat history, both or
   neither.
2. Roughly what period our conversations cover, as far as you can tell.
3. Anything that limits how complete this answer can be.

If you have no memory or history of me at all, say so and stop there.

## Output format

Then list facts in this exact format, numbered continuously across all parts:

[N] CATEGORY | fact
    when: approximate date or period the fact is from (e.g. 2024-03, "early 2025", "unknown")
    evidence: what conversation or memory it comes from, briefly
    confidence: high (I told you directly) / medium (clearly implied) / low (inferred)

CATEGORY is one of:
IDENTITY, EDUCATION, EXPERIENCE, PROJECT, SKILL, ACHIEVEMENT, LANGUAGE,
INTEREST, PERSONALITY, WORK_STYLE, VALUES, GOALS, CONSTRAINTS, OTHER

What to cover:
- IDENTITY: name, location, nationality, contact or online profiles I mentioned.
- EDUCATION: degrees, schools, courses, grades, thesis topics, academic projects.
- EXPERIENCE: jobs, internships, freelance work, volunteering: role, organisation,
  dates, what I did, results.
- PROJECT: anything I built, wrote, designed or researched, including things I
  built *with your help*. Name, what it does, technologies, my role, status,
  how it went. Don't skip small or unfinished ones; they reveal interests.
- SKILL: programming languages, frameworks, tools, platforms, domains and soft
  skills, with how much I seemed to use them and how good I seemed.
- ACHIEVEMENT: certifications, awards, publications, competitions, extracurriculars.
- LANGUAGE: spoken languages and level.
- INTEREST: topics I keep coming back to, hobbies, fields I'm curious about.
- PERSONALITY and WORK_STYLE: how I approach problems, learn, communicate,
  organise work; strengths and weaknesses you noticed.
- VALUES and GOALS: what I care about in work and life, career ambitions,
  the kind of company, role or life I said I wanted.
- CONSTRAINTS: location, money, time, visa, family or health constraints I
  mentioned that affect job choices.

## Final part

End with:
1. **Unknown:** important things for a job search that you don't know about me.
2. **Questions:** the 5 to 10 questions you would ask me to fill the biggest gaps.
3. **Patterns:** a short paragraph on what you think I'm best at and what kind of
   work seems to suit me, clearly marked as your interpretation.

Your answer will be long. Split it into parts of about 40 facts. At the end of
each part, write "Reply 'continue' for part X" and wait. After the final part,
write "END OF EXPORT".
````
