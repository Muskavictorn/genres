const PDFParser = require("pdf2json")

const { generateInterviewReport, generateResumePdf } = require("../services/ai.service")
const interviewReportModel = require("../models/interviewReport.model")




/**
 * @description Controller to generate interview report based on user self description, resume and job description.
 */
async function generateInterViewReportController(req, res) {
    try {
        console.log("=== Starting interview report generation ===")
        console.log("Request headers:", req.headers)
        console.log("User ID:", req.user?.id)
        console.log("File received:", !!req.file, req.file?.originalname)
        console.log("Body keys:", Object.keys(req.body))
        console.log("Body:", req.body)

        // Validate authentication
        if (!req.user) {
            return res.status(401).json({
                message: "Unauthorized. Please login first."
            })
        }

        // Validate required fields - need jobDescription + (resumeFile OR selfDescription)
        const { selfDescription, jobDescription } = req.body

        console.log("jobDescription:", jobDescription, "type:", typeof jobDescription)
        console.log("selfDescription:", selfDescription, "type:", typeof selfDescription)

        if (!jobDescription || jobDescription.trim() === "") {
            return res.status(400).json({
                message: "Job description is required and cannot be empty."
            })
        }

        // Check if we have either a resume file or a non-empty self-description
        const hasSelfDescription = selfDescription && selfDescription.trim().length > 0
        const hasResumeFile = !!req.file

        console.log("hasSelfDescription:", hasSelfDescription)
        console.log("hasResumeFile:", hasResumeFile)

        if (!hasResumeFile && !hasSelfDescription) {
            return res.status(400).json({
                message: "Either a resume file or self-description is required."
            })
        }

        // Use resume from file if available, otherwise use empty string
        let resumeText = ""
        if (req.file) {
            console.log("Parsing PDF...")
            console.log("File details:", {
                originalname: req.file.originalname,
                mimetype: req.file.mimetype,
                size: req.file.buffer?.length
            })

            try {
                resumeText = await new Promise((resolve, reject) => {
                    const pdfParser = new PDFParser(null, true)

                    pdfParser.on("pdfParser_dataError", (errData) => {
                        console.error("PDF ERROR:", errData)
                        reject(new Error(errData.parserError || "PDF parsing failed"))
                    })

                    pdfParser.on("pdfParser_dataReady", (pdfData) => {
                        try {
                            let extractedText = ""
                            if (pdfData.Pages) {
                                for (const page of pdfData.Pages) {
                                    if (page.Texts) {
                                        for (const textObj of page.Texts) {
                                            const text = textObj.R?.[0]?.T
                                            if (text) {
                                                try {
                                                    extractedText += decodeURIComponent(text) + " "
                                                } catch {
                                                    extractedText += text + " "
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            console.log("PDF parsed successfully. Text length:", extractedText.length)
                            resolve(extractedText)
                        } catch (error) {
                            reject(new Error("Failed to extract text from PDF: " + error.message))
                        }
                    })

                    pdfParser.parseBuffer(req.file.buffer)
                })
            } catch (pdfError) {
                console.error("PDF ERROR:", pdfError)
                return res.status(400).json({
                    message: pdfError.message || "Failed to parse PDF file"
                })
            }
        }

        console.log("Calling AI service...")
        const interViewReportByAi = await generateInterviewReport({
            resume: resumeText,
            selfDescription: selfDescription || "",
            jobDescription
        })
        console.log("AI report generated successfully")

        console.log("Saving to database...")
        const interviewReport = await interviewReportModel.create({
            user: req.user.id,
            resume: resumeText,
            selfDescription: selfDescription || "",
            jobDescription,
            ...interViewReportByAi
        })
        console.log("Interview report saved to database")

        res.status(201).json({
            message: "Interview report generated successfully.",
            interviewReport
        })
    } catch (error) {
        console.error("=== Error in generateInterViewReportController ===")
        console.error("Error name:", error.name)
        console.error("Error message:", error.message)
        console.error("Error stack:", error.stack)

        // Determine appropriate status code and user-friendly message
        let statusCode = 500
        let message = "Failed to generate interview report."
        let userMessage = "An error occurred while generating your interview report. Please try again."

        if (error.message.includes("API key")) {
            statusCode = 500
            userMessage = "Server configuration error: AI API key is not set up properly."
        } else if (error.message.includes("after") && error.message.includes("attempts")) {
            // Retry failure - API is down
            statusCode = 503
            userMessage = "AI service is temporarily unavailable. We've tried multiple times. Please wait a few minutes and try again."
        } else if (error.message.includes("503") || error.message.includes("Service Unavailable")) {
            statusCode = 503
            userMessage = "AI service is temporarily unavailable. Please try again in a few moments."
        } else if (error.message.includes("429")) {
            statusCode = 429
            userMessage = "Too many requests. Please wait a moment before trying again."
        } else if (error.message.includes("Failed to parse PDF")) {
            statusCode = 400
            userMessage = "Unable to parse the PDF file. Ensure it's a valid PDF document. Try converting the file or uploading a different resume."
        } else if (error.message.includes("PDF")) {
            statusCode = 400
            userMessage = "Invalid or corrupted PDF file. Please try with a different file."
        } else if (error.message.includes("JSON")) {
            statusCode = 400
            userMessage = "Invalid response format from AI service. Please try again."
        }

        res.status(statusCode).json({
            message: userMessage,
            details: error.message
        })
    }
}

/**
 * @description Controller to get interview report by interviewId.
 */
async function getInterviewReportByIdController(req, res) {
    try {
        const { interviewId } = req.params

        const interviewReport = await interviewReportModel.findOne({ _id: interviewId, user: req.user.id })

        if (!interviewReport) {
            return res.status(404).json({
                message: "Interview report not found."
            })
        }

        res.status(200).json({
            message: "Interview report fetched successfully.",
            interviewReport
        })
    } catch (error) {
        console.error("Error fetching interview report:", error)
        res.status(500).json({
            message: "Failed to fetch interview report.",
            error: error.message
        })
    }
}


/** 
 * @description Controller to get all interview reports of logged in user.
 */
async function getAllInterviewReportsController(req, res) {
    try {
        const interviewReports = await interviewReportModel.find({ user: req.user.id }).sort({ createdAt: -1 }).select("-resume -selfDescription -jobDescription -__v -technicalQuestions -behavioralQuestions -skillGaps -preparationPlan")

        res.status(200).json({
            message: "Interview reports fetched successfully.",
            interviewReports
        })
    } catch (error) {
        console.error("Error fetching interview reports:", error)
        res.status(500).json({
            message: "Failed to fetch interview reports.",
            error: error.message
        })
    }
}


/**
 * @description Controller to generate resume PDF based on user self description, resume and job description.
 */
async function generateResumePdfController(req, res) {
    try {
        const { interviewReportId } = req.params

        const interviewReport = await interviewReportModel.findById(interviewReportId)

        if (!interviewReport) {
            return res.status(404).json({
                message: "Interview report not found."
            })
        }

        const { resume, jobDescription, selfDescription } = interviewReport

        const pdfBuffer = await generateResumePdf({ resume, jobDescription, selfDescription })

        res.set({
            "Content-Type": "application/pdf",
            "Content-Disposition": `attachment; filename=resume_${interviewReportId}.pdf`
        })

        res.send(pdfBuffer)
    } catch (error) {
        console.error("Error generating resume PDF:", error)
        res.status(500).json({
            message: "Failed to generate resume PDF.",
            error: error.message
        })
    }
}

module.exports = { generateInterViewReportController, getInterviewReportByIdController, getAllInterviewReportsController, generateResumePdfController }