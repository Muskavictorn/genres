const { GoogleGenAI } = require("@google/genai")
const { z } = require("zod")
const { zodToJsonSchema } = require("zod-to-json-schema")
const puppeteer = require("puppeteer")

// Validate API key is set
if (!process.env.GOOGLE_GENAI_API_KEY) {
    console.warn("WARNING: GOOGLE_GENAI_API_KEY environment variable is not set")
}

const ai = new GoogleGenAI({
    apiKey: process.env.GOOGLE_GENAI_API_KEY
})


const interviewReportSchema = z.object({
    matchScore: z.number().describe("A score between 0 and 100 indicating how well the candidate's profile matches the job describe"),
    technicalQuestions: z.array(z.object({
        question: z.string().describe("The technical question can be asked in the interview"),
        intention: z.string().describe("The intention of interviewer behind asking this question"),
        answer: z.string().describe("How to answer this question, what points to cover, what approach to take etc.")
    })).describe("Technical questions that can be asked in the interview along with their intention and how to answer them"),
    behavioralQuestions: z.array(z.object({
        question: z.string().describe("The technical question can be asked in the interview"),
        intention: z.string().describe("The intention of interviewer behind asking this question"),
        answer: z.string().describe("How to answer this question, what points to cover, what approach to take etc.")
    })).describe("Behavioral questions that can be asked in the interview along with their intention and how to answer them"),
    skillGaps: z.array(z.object({
        skill: z.string().describe("The skill which the candidate is lacking"),
        severity: z.enum([ "low", "medium", "high" ]).describe("The severity of this skill gap, i.e. how important is this skill for the job and how much it can impact the candidate's chances")
    })).describe("List of skill gaps in the candidate's profile along with their severity"),
    preparationPlan: z.array(z.object({
        day: z.number().describe("The day number in the preparation plan, starting from 1"),
        focus: z.string().describe("The main focus of this day in the preparation plan, e.g. data structures, system design, mock interviews etc."),
        tasks: z.array(z.string()).describe("List of tasks to be done on this day to follow the preparation plan, e.g. read a specific book or article, solve a set of problems, watch a video etc.")
    })).describe("A day-wise preparation plan for the candidate to follow in order to prepare for the interview effectively"),
    title: z.string().describe("The title of the job for which the interview report is generated"),
})

async function generateInterviewReport({ resume, selfDescription, jobDescription }) {
    const maxRetries = 3
    let lastError = null

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            if (!process.env.GOOGLE_GENAI_API_KEY) {
                throw new Error("Google Gemini API key is not configured.")
            }

            const prompt = `You are an expert interview coach. Generate a detailed interview preparation report for a candidate.

CANDIDATE INFORMATION:
Resume: ${resume || "Not provided"}
Self Description: ${selfDescription || "Not provided"}
Target Job: ${jobDescription}

Generate a comprehensive JSON response with EXACTLY these fields (no extra fields):
{
  "matchScore": <number 0-100>,
  "title": "<job title extracted from job description>",
  "technicalQuestions": [{"question": "<question>", "intention": "<why ask this>", "answer": "<how to answer>"}],
  "behavioralQuestions": [{"question": "<question>", "intention": "<why ask this>", "answer": "<how to answer>"}],
  "skillGaps": [{"skill": "<skill>", "severity": "<low|medium|high>"}],
  "preparationPlan": [{"day": <number>, "focus": "<focus area>", "tasks": ["<task1>", "<task2>"]}]
}

Ensure the response is VALID JSON that can be parsed. Generate 3-5 technical questions, 3-5 behavioral questions, 2-4 skill gaps, and a 5-day preparation plan.`

            console.log(`Attempt ${attempt}/${maxRetries}: Calling Google Gemini API...`)
            
            const response = await ai.models.generateContent({
                model: "gemini-1.5-flash",
                contents: [{
                    role: "user",
                    parts: [{ text: prompt }]
                }],
                generationConfig: {
                    responseMimeType: "application/json",
                }
            })

            if (!response) {
                throw new Error("No response from API")
            }

            // Extract text from response
            let textContent = null
            if (response.candidates && response.candidates.length > 0) {
                textContent = response.candidates[0]?.content?.parts?.[0]?.text
            } else if (response.text) {
                textContent = response.text
            }

            if (!textContent) {
                throw new Error("Empty response from Google Gemini API")
            }

            console.log("Response received, parsing JSON...")
            const parsedResponse = JSON.parse(textContent)
            console.log("Successfully generated interview report")
            return parsedResponse

        } catch (error) {
            lastError = error
            console.error(`Attempt ${attempt} failed:`, error.message)
            console.error(`Error details:`, {
                status: error.status,
                statusCode: error.statusCode,
                response: error.response?.status,
                code: error.code
            })
            
            // Check if error is retryable (503, 429, timeout errors)
            const errorMessage = error.message?.toLowerCase() || ""
            const statusCode = error.status || error.statusCode || error.response?.status
            const errorCode = error.code?.toLowerCase() || ""
            
            const isRetryable = errorMessage.includes("503") || 
                               errorMessage.includes("429") || 
                               errorMessage.includes("timeout") ||
                               errorMessage.includes("econnrefused") ||
                               errorMessage.includes("temporarily") ||
                               statusCode === 503 ||
                               statusCode === 429 ||
                               errorCode.includes("econnrefused") ||
                               errorCode.includes("timeout")
            
            console.log(`Is retryable: ${isRetryable}, Attempt: ${attempt}/${maxRetries}`)
            
            if (!isRetryable || attempt === maxRetries) {
                break
            }
            
            // Wait before retrying (exponential backoff)
            const delayMs = Math.pow(2, attempt - 1) * 1000
            console.log(`Retrying in ${delayMs}ms...`)
            await new Promise(resolve => setTimeout(resolve, delayMs))
        }
    }

    // If all retries failed, throw error
    console.error("All retry attempts failed")
    throw new Error(`Failed to generate interview report after ${maxRetries} attempts: ${lastError?.message || 'Unknown error'}`)
}



async function generatePdfFromHtml(htmlContent) {
    let browser = null
    try {
        browser = await puppeteer.launch({ headless: true })
        const page = await browser.newPage();
        await page.setContent(htmlContent, { waitUntil: "networkidle0" })

        const pdfBuffer = await page.pdf({
            format: "A4", margin: {
                top: "20mm",
                bottom: "20mm",
                left: "15mm",
                right: "15mm"
            }
        })

        return pdfBuffer
    } catch (error) {
        console.error("Error in generatePdfFromHtml:", error.message)
        throw new Error(`Failed to generate PDF: ${error.message}`)
    } finally {
        if (browser) {
            await browser.close()
        }
    }
}

async function generateResumePdf({ resume, selfDescription, jobDescription }) {
    try {
        if (!process.env.GOOGLE_GENAI_API_KEY) {
            throw new Error("Google Gemini API key is not configured. Please set GOOGLE_GENAI_API_KEY environment variable.")
        }

        const resumePdfSchema = z.object({
            html: z.string().describe("The HTML content of the resume which can be converted to PDF using any library like puppeteer")
        })

        const prompt = `Generate resume for a candidate with the following details:
                        Resume: ${resume}
                        Self Description: ${selfDescription}
                        Job Description: ${jobDescription}

                        the response should be a JSON object with a single field "html" which contains the HTML content of the resume which can be converted to PDF using any library like puppeteer.
                        The resume should be tailored for the given job description and should highlight the candidate's strengths and relevant experience. The HTML content should be well-formatted and structured, making it easy to read and visually appealing.
                        The content of resume should be not sound like it's generated by AI and should be as close as possible to a real human-written resume.
                        you can highlight the content using some colors or different font styles but the overall design should be simple and professional.
                        The content should be ATS friendly, i.e. it should be easily parsable by ATS systems without losing important information.
                        The resume should not be so lengthy, it should ideally be 1-2 pages long when converted to PDF. Focus on quality rather than quantity and make sure to include all the relevant information that can increase the candidate's chances of getting an interview call for the given job description.
                    `

        console.log("Calling Google Gemini API for resume PDF generation...")

        const response = await ai.models.generateContent({
            model: "gemini-1.5-flash",
            contents: [{
                role: "user",
                parts: [{ text: prompt }]
            }],
            generationConfig: {
                responseMimeType: "application/json",
                responseSchema: zodToJsonSchema(resumePdfSchema),
            }
        })

        if (!response || !response.candidates || response.candidates.length === 0) {
            throw new Error("Empty response from Google Gemini API")
        }

        const textContent = response.candidates[0]?.content?.parts?.[0]?.text
        if (!textContent) {
            throw new Error("No text content in API response")
        }

        const jsonContent = JSON.parse(textContent)

        const pdfBuffer = await generatePdfFromHtml(jsonContent.html)
        console.log("Successfully generated resume PDF")

        return pdfBuffer
    } catch (error) {
        console.error("Error in generateResumePdf:", error.message, error)
        throw new Error(`Failed to generate resume PDF: ${error.message}`)
    }
}

module.exports = { generateInterviewReport, generateResumePdf }