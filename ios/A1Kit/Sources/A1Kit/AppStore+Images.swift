import Foundation

extension AppStore {
  /// Until then, a project without links or images may still have them.
  public var linksAndImagesLoaded: Bool { (links != nil || linksFailed) && (images != nil || imagesFailed) }

  /// Reloads `images` (after connecting, and on every `images-changed`). A newer call replaces a running one.
  public func reloadImages() {
    imagesLoad?.cancel()
    imagesFresh = false
    let asked = boardMoves.asked()
    imagesLoad = Task {
      do {
        var fresh = try await api.images()
        guard !Task.isCancelled else { return }
        for i in fresh.indices {
          if let place = boardMoves.place(of: fresh[i].id, in: fresh[i].projectId, since: asked) { fresh[i].board = place }
        }
        boardMoves.listed(asked)
        images = fresh
        imagesFailed = false
        imagesFresh = true
        await imageFiles.keep(fresh)
      } catch {
        if !Task.isCancelled, images == nil { imagesFailed = true }
      }
    }
  }

  /// Images in projects you still have, plus your private ones (never those of an account that signed out here).
  public var visibleImages: [SavedImage] {
    (images ?? []).filter { image in image.projectId.map { projects[$0] != nil } ?? (image.ownerId == me?.id) }
  }

  /// One project's images, or your private ones (`projectId` nil).
  public func images(in projectId: ProjectID?) -> [SavedImage] {
    visibleImages.filter { $0.projectId == projectId }
  }

  public func image(_ id: ImageID) -> SavedImage? { visibleImages.first { $0.id == id } }

  /// Uploads a picture. Throws so the form can offer to try again (see `imageErrorMessage`).
  @discardableResult
  public func addImage(_ prepared: PreparedImage, caption: String?, projectId: ProjectID?) async throws -> SavedImage {
    do {
      let image = try await api.uploadImage(prepared, caption: caption, sourceUrl: nil, projectId: projectId)
      await imageFiles.add(prepared.data, for: image)
      images = [image] + (images ?? []).filter { $0.id != image.id }
      return image
    } catch {
      if case APIError.unauthorized = error { signedOutLocally() }
      throw error
    }
  }

  /// An empty caption clears it.
  public func setImageCaption(_ id: ImageID, _ text: String) {
    let trimmed = SavedImage.clippedCaption(text)
    let caption = trimmed.isEmpty ? nil : trimmed
    guard let image = image(id), image.caption != caption else { return }
    change(id, ImagePatch(caption: .some(caption))) { $0.caption = caption }
  }

  /// Moves an image to a project, or makes it private (`projectId` nil). A note you were editing goes in the same
  /// request, so the people there never see the one you replaced.
  /// The task says whether the server accepted it. Nil: it was already there, and nothing was sent.
  @discardableResult
  public func moveImage(_ id: ImageID, to projectId: ProjectID?, caption draft: String? = nil) -> Task<Bool, Never>? {
    guard let image = image(id), image.projectId != projectId else { return nil }
    let owner = projectId == nil ? me?.id : nil
    var patch = ImagePatch(projectId: .some(projectId))
    let note = draft.map(SavedImage.clippedCaption)
    let caption = note?.isEmpty == true ? nil : note
    if draft != nil { patch.caption = .some(caption) }
    return change(id, patch) {
      $0.projectId = projectId
      $0.ownerId = owner
      if draft != nil { $0.caption = caption }
    }
  }

  /// The note that couldn't be saved the last time, to try again. It's handed over once.
  public func takeUnsavedImageCaption(_ id: ImageID) -> String? { unsavedImageCaptions.removeValue(forKey: id) }

  /// Shows the change at once; if the server refuses it, the image goes back to what the server has.
  /// Each image's changes are sent in order, and only the last answer is shown: an older one would undo a newer change.
  @discardableResult
  private func change(_ id: ImageID, _ patch: ImagePatch, _ edit: (inout SavedImage) -> Void) -> Task<Bool, Never>? {
    guard let i = images?.firstIndex(where: { $0.id == id }), let before = images?[i] else { return nil }
    var edited = before
    edit(&edited)
    images?[i] = edited
    let previous = imageWrites[id]
    let asked = boardMoves.asked()
    let turn = UUID()
    let task = Task { () -> Bool in
      _ = await previous?.last.value
      do {
        let saved = try await api.updateImage(id: id, patch)
        imageWrites[id]?.confirmed = saved
        imageWrites[id]?.asked = asked
        settle(id, turn)
        return true
      } catch {
        if imageWrites[id] != nil, let caption = patch.caption { unsavedImageCaptions[id] = caption ?? "" }
        settle(id, turn)
        reloadImages() // someone else may have changed it meanwhile
        fail(error)
        return false
      }
    }
    imageWrites[id] = ImageWrites(last: task, turn: turn, confirmed: previous?.confirmed ?? before, asked: previous?.asked ?? asked)
    return task
  }

  private func settle(_ id: ImageID, _ turn: UUID) {
    guard let writes = imageWrites[id], writes.turn == turn else { return }
    imageWrites[id] = nil
    replace(writes.confirmed, asked: writes.asked)
  }

  private func replace(_ image: SavedImage, asked: Int) {
    guard let i = images?.firstIndex(where: { $0.id == image.id }) else { return }
    var image = image
    // It may have moved on the Canvas meanwhile.
    if let place = boardMoves.place(of: image.id, in: image.projectId, since: asked) { image.board = place }
    images?[i] = image
  }

  /// Puts an image in its place: newest first, like the server's list.
  private func insert(_ image: SavedImage) {
    images = ((images ?? []).filter { $0.id != image.id } + [image]).sorted { $0.createdAt > $1.createdAt }
  }

  /// Deletes an image for everyone who can see it. Returns what "Deshacer" runs: brings the image back.
  public func deleteImage(_ id: ImageID) -> @MainActor @Sendable () -> Void {
    let before = image(id)
    images?.removeAll { $0.id == id }
    let deleted = Task { () -> Bool in
      do {
        try await api.deleteImage(id: id)
        return true
      } catch {
        if let before { insert(before) }
        fail(error)
        return false
      }
    }
    return { [weak self] in
      Task { @MainActor in
        guard await deleted.value, let self else { return }
        do {
          self.insert(try await self.api.restoreImage(id: id))
        } catch {
          self.fail(error)
        }
      }
    }
  }
}

struct ImageWrites {
  let last: Task<Bool, Never>
  let turn: UUID
  /// The image as the server last said it is.
  var confirmed: SavedImage
  /// When it was asked for that (`BoardMoves.asked`).
  var asked: Int
}
