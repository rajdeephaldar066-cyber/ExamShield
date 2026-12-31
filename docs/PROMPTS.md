# Prompt Engineering for Exam Generation

Use these prompts with the Gemini API to ensure structured output.

## PDF Parsing Prompt
"You are an expert educational AI. Extract questions from the provided PDF content. 
Return ONLY a valid JSON object in the following structure. Do not include markdown formatting or conversational filler.

Schema:
{
  \"exam_title\": \"String\",
  \"questions\": [
    {
      \"id\": Integer,
      \"text\": \"String\",
      \"type\": \"multiple_choice\" | \"text\",
      \"options\": [\"String\"], // Only if multiple_choice
      \"correct_answer\": \"String\"
    }
  ]
}

Input content: {pdf_text_content}"

## Safety and Security Constraints
- If the PDF contains non-question material (e.g., instructions, filler), ignore it.
- If the PDF is unreadable, return {"error": "Unable to parse"}.
